import React, { useEffect, useState, useRef } from 'react'
import io from 'socket.io-client'
import axios from 'axios'
import TableMap from './TableMap'

const SOCKET_URL = 'http://localhost:4000'

export default function App() {
  const [errors, setErrors] = useState([])
  const [connStatus, setConnStatus] = useState('disconnected')
  const [socket, setSocket] = useState(null)
  const [tables, setTables] = useState([])
  const [menu, setMenu] = useState([])
  const [currentSession, setCurrentSession] = useState(null)
  const [sessionCodeInput, setSessionCodeInput] = useState('')
  const [managerPassword, setManagerPassword] = useState('')
  const [customItem, setCustomItem] = useState({ name: '', price: '' })
  const [mode, setMode] = useState(null) // null | 'waiter' | 'manager' - chosen login flow
  const [selectedTable, setSelectedTable] = useState(null)
  const selectedTableRef = useRef(null)
  const sessionRef = useRef(null)
  const [ticketItems, setTicketItems] = useState([])
  const [role, setRole] = useState('waiter') // 'waiter' or 'manager'
  const [newMenuItem, setNewMenuItem] = useState({ name: '', price: '', category: '' })
  const [newTable, setNewTable] = useState({ name: '', x: 50, y: 50, capacity: 4 })

  useEffect(() => {
    const s = io(SOCKET_URL, { autoConnect: true })
    setSocket(s)
    setConnStatus('connecting')
    s.on('connect', () => setConnStatus('connected'))
    s.on('disconnect', () => setConnStatus('disconnected'))
    s.on('connect_error', () => setConnStatus('error'))
    s.on('tables:update', () => {
      // only refetch when a session is active
      if (!sessionRef.current) return
      fetchTables()
    })
    s.on('menu:update', () => {
      if (!sessionRef.current) return
      fetchMenu()
    })
    s.on('ticket:update', ({ tableId }) => {
      // only refresh if the user currently has that table selected
      const sel = selectedTableRef.current
      if (sel && sel.id === tableId) {
        axios.get(`${SOCKET_URL}/api/table/${tableId}/ticket`).then((res) => {
          setTicketItems(res.data.items || [])
        }).catch(() => setTicketItems([]))
      }
    })
    return () => s.disconnect()
  }, [])

  // keep sessionRef in sync for callbacks
  useEffect(() => { sessionRef.current = currentSession }, [currentSession])

  function fetchTables() {
    const code = sessionRef.current ? sessionRef.current.code : null
    const url = code ? `${SOCKET_URL}/api/tables?sessionCode=${code}` : `${SOCKET_URL}/api/tables`
    axios.get(url).then(res => setTables(res.data)).catch(() => setTables([]))
  }

  function fetchMenu() {
    const code = sessionRef.current ? sessionRef.current.code : null
    const url = code ? `${SOCKET_URL}/api/menu?sessionCode=${code}` : `${SOCKET_URL}/api/menu`
    axios.get(url).then(res => setMenu(res.data)).catch(() => setMenu([]))
  }

  useEffect(() => {
    function onError(e) {
      const msg = e && e.message ? e.message : (e && e.error && e.error.message) || String(e)
      setErrors((es) => [...es, { type: 'error', message: msg, stack: e.error ? e.error.stack : e?.error?.stack || '' }])
    }
    function onRejection(e) {
      const reason = e.reason || e
      setErrors((es) => [...es, { type: 'unhandledrejection', message: reason && reason.message ? reason.message : String(reason), stack: reason && reason.stack ? reason.stack : '' }])
    }
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onRejection)
    return () => {
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onRejection)
    }
  }, [])

  useEffect(() => {
    if (!selectedTable) {
      selectedTableRef.current = null
      setTicketItems([])
      return
    }
    selectedTableRef.current = selectedTable
    axios.get(`${SOCKET_URL}/api/table/${selectedTable.id}/ticket`).then((res) => {
      setTicketItems(res.data.items || [])
    }).catch(() => setTicketItems([]))
  }, [selectedTable])

  // when session changes load tables/menu
  useEffect(() => {
    fetchTables()
    fetchMenu()
  }, [currentSession])

  // derived aggregated ticket view
  const aggregated = React.useMemo(() => {
    const list = Array.isArray(ticketItems) ? ticketItems : []
    const m = new Map()
    list.forEach(it => {
      const key = it.menu_item_id ? `${it.menu_item_id}` : `${it.name}:${it.price_cents}`
      const cur = m.get(key) || { menu_item_id: it.menu_item_id, name: it.name, price_cents: it.price_cents, qty: 0 }
      cur.qty += (it.qty || 1)
      m.set(key, cur)
    })
    return Array.from(m.values())
  }, [ticketItems])

  const totalCents = aggregated.reduce((s, it) => s + (it.price_cents || 0) * (it.qty || 0), 0)

  function removeItem(menuItemId) {
    if (!socket || !selectedTable) return
    socket.emit('ticket:removeItem', { tableId: selectedTable.id, menuItemId })
  }

  function addItem(menuItemId) {
    if (!selectedTable) {
      console.log('No table selected — cannot add item')
      return
    }
    console.log('addItem called', { menuItemId, selectedTableId: selectedTable.id, socketConnected: !!(socket && socket.connected) })
    if (socket && socket.connected) {
      socket.emit('ticket:addItem', { tableId: selectedTable.id, menuItemId })
      return
    }
    // fallback to HTTP POST
    axios.post(`${SOCKET_URL}/api/table/${selectedTable.id}/ticket/add`, { menuItemId }).catch((e) => console.error('fallback add failed', e))
  }

  async function createMenu() {
    if (!newMenuItem.name || !newMenuItem.price || !newMenuItem.category) return
    const cents = Math.round(parseFloat(newMenuItem.price) * 100)
    const body = { name: newMenuItem.name, price_cents: cents, category: newMenuItem.category }
    if (currentSession && currentSession.id) body.sessionId = currentSession.id
    await axios.post(`${SOCKET_URL}/api/menu`, body)
    setNewMenuItem({ name: '', price: '', category: '' })
  }

  async function deleteMenu(id) {
    await axios.delete(`${SOCKET_URL}/api/menu/${id}`)
  }

  async function createTable() {
    if (!newTable.name || !newTable.capacity) return
    const body = { name: newTable.name, capacity: Number(newTable.capacity || 4) }
    if (currentSession && currentSession.code) body.sessionCode = currentSession.code
    try {
      await axios.post(`${SOCKET_URL}/api/tables`, body)
      setNewTable({ name: '', x: 50, y: 50, capacity: 4 })
    } catch (e) {
      console.error('create table failed', e)
    }
  }

  async function deleteTable(id) {
    if (!id) return
    try {
      await axios.delete(`${SOCKET_URL}/api/tables/${id}`)
      if (selectedTable && selectedTable.id === id) setSelectedTable(null)
    } catch (e) {
      console.error('delete failed', e)
    }
  }

  async function moveTable(id, x, y) {
    try {
      await axios.put(`${SOCKET_URL}/api/tables/${id}`, { x, y })
    } catch (e) {
      console.error('move failed', e)
    }
  }

  async function createSession() {
    try {
      const res = await axios.post(`${SOCKET_URL}/api/sessions`, { password: managerPassword, name: 'Manager session' })
      setCurrentSession(res.data)
      setRole('manager')
      setMode(null)
      setManagerPassword('')
    } catch (e) {
      console.error('create session failed', e)
      alert('Invalid manager password')
    }
  }

  async function startSession() {
    if (!currentSession || !currentSession.code) return
    try {
      const res = await axios.post(`${SOCKET_URL}/api/sessions/${currentSession.code}/start`)
      setCurrentSession(res.data)
    } catch (e) {
      console.error('start session failed', e)
    }
  }

  async function joinSession() {
    if (!sessionCodeInput) return
    try {
      const res = await axios.get(`${SOCKET_URL}/api/sessions/${sessionCodeInput}`)
      setCurrentSession(res.data)
      setRole('waiter')
      setMode(null)
      setSessionCodeInput('')
    } catch (e) {
      console.error('join session failed', e)
      alert('Session not found')
    }
  }

  function leaveSession() {
    setCurrentSession(null)
  }

  async function addCustomItem(name, price) {
    if (!selectedTable) return
    const cents = Math.round(parseFloat(price) * 100)
    try {
      await axios.post(`${SOCKET_URL}/api/table/${selectedTable.id}/ticket/add-custom`, { name, price_cents: cents, sessionCode: currentSession ? currentSession.code : undefined })
      setCustomItem({ name: '', price: '' })
    } catch (e) {
      console.error('add custom failed', e)
    }
  }

  return (
    <div className="app">
      {errors.length > 0 && (
        <div className="debug-overlay" role="alert">
          <div className="debug-header">Debug — Errors</div>
          <div className="debug-info">Conn: {connStatus} | Errors: {errors.length}</div>
          <div className="debug-list">
            {errors.map((e, i) => (
              <div key={i} className="debug-item">
                <div className="debug-type">{e.type}</div>
                <div className="debug-msg">{e.message}</div>
                {e.stack && <pre className="debug-stack">{e.stack}</pre>}
              </div>
            ))}
          </div>
          <button className="debug-close" onClick={() => setErrors([])}>Clear</button>
        </div>
      )}
      <header className="topbar">Restaurant Floor — Multi-device realtime
        <span style={{float:'right',fontSize:12,opacity:0.8,marginRight:12}}>Socket: {connStatus}</span>
      </header>
      {currentSession ? (
        <div className="content">
          <TableMap tables={tables} onSelect={setSelectedTable} onMove={moveTable} />
          <aside className="sidebar">
          <div style={{display:'flex',gap:8,marginBottom:12}}>
            <button onClick={() => setRole('waiter')} style={{flex:1,opacity:role==='waiter'?1:0.6}}>Waiter</button>
            <button onClick={() => setRole('manager')} style={{flex:1,opacity:role==='manager'?1:0.6}}>Manager</button>
          </div>

          {/* Session / login area */}
          {role === 'manager' && !currentSession && (
            <div style={{marginBottom:12}}>
              <input placeholder="Manager pass" value={managerPassword} onChange={e=>setManagerPassword(e.target.value)} />
              <button onClick={createSession}>Create Session</button>
            </div>
          )}
          {role === 'manager' && currentSession && (
            <div style={{marginBottom:12}}>
              <div>Session code: <strong>{currentSession.code}</strong></div>
              <div>Started: {currentSession.started ? 'Yes' : 'No'}</div>
              <div style={{display:'flex',gap:8,marginTop:6}}>
                <button onClick={startSession}>Start Session</button>
                <button onClick={leaveSession}>End/Leave</button>
              </div>
            </div>
          )}

          {role === 'waiter' && !currentSession && (
            <div style={{marginBottom:12}}>
              <input placeholder="Enter session code" value={sessionCodeInput} onChange={e=>setSessionCodeInput(e.target.value)} />
              <button onClick={joinSession}>Join</button>
            </div>
          )}
          {role === 'waiter' && currentSession && (
            <div style={{marginBottom:12}}>
              <div>Joined session: <strong>{currentSession.code}</strong></div>
              <button onClick={leaveSession}>Leave</button>
            </div>
          )}

          {/* Table selector moved into sidebar for clarity */}
          <div className="panel">
            <div style={{fontWeight:700,marginBottom:8}}>Tables</div>
            <div style={{display:'flex',gap:8,flexDirection:'column'}}>
              <select value={selectedTable ? selectedTable.id : ''} onChange={e => setSelectedTable(tables.find(t => t.id === e.target.value) || null)}>
                <option value="">Select a table...</option>
                {tables.map(t => (
                  <option key={t.id} value={t.id}>{t.name} — {t.capacity || '–'}p</option>
                ))}
              </select>
              <div style={{display:'flex',gap:8}}>
                <button onClick={() => setSelectedTable(null)}>Clear</button>
                <button onClick={() => selectedTable && deleteTable(selectedTable.id)} style={{background:'#ff6b6b'}}>Delete</button>
              </div>
            </div>
          </div>

          {role === 'waiter' && (
            (selectedTable ? (
              <div>
                <h3>{selectedTable.name}</h3>
                <p>Status: {selectedTable.status}</p>
                <h4>Ticket</h4>
                <div className="ticket-list">
                  {aggregated.length === 0 && <div className="muted">No items</div>}
                  {aggregated.map((it) => (
                    <div key={it.menu_item_id} className="ticket-row">
                      <div className="ticket-info">
                        <div className="ticket-name">{it.name}</div>
                        <div className="ticket-sub">{(it.price_cents/100).toFixed(2)} each</div>
                      </div>
                      <div className="ticket-actions">
                        <button className="qty-btn" onClick={() => removeItem(it.menu_item_id)}>-</button>
                        <div className="qty">{it.qty}</div>
                        <button className="qty-btn" onClick={() => addItem(it.menu_item_id)}>+</button>
                      </div>
                      <div className="ticket-line">{((it.price_cents/100) * it.qty).toFixed(2)}</div>
                    </div>
                  ))}
                </div>
                <div className="ticket-total">Total: {(totalCents/100).toFixed(2)}</div>

                <h4>Add item</h4>
                <div className="menu-list">
                  {menu.map((m) => (
                    <button key={m.id} onClick={() => addItem(m.id)}>{m.name} — {(m.price_cents/100).toFixed(2)}</button>
                  ))}
                  {menu.length === 0 && <div>No menu</div>}
                </div>
              </div>
            ) : (
              <div>Select a table</div>
            ))
          )}

          {role === 'manager' && (
            <div>
                <h3>Create Table</h3>
              <div style={{display:'flex',gap:8,marginBottom:12,alignItems:'center'}}>
                <input placeholder="Table name" value={newTable.name} onChange={e=>setNewTable(s=>({...s,name:e.target.value}))} />
                <input placeholder="Capacity" style={{width:100}} value={newTable.capacity} onChange={e=>setNewTable(s=>({...s,capacity:e.target.value}))} />
                <button onClick={createTable}>Add Table</button>
              </div>
              <h3>Menu Editor</h3>
              <div style={{display:'flex',flexDirection:'column',gap:8}}>
                <input placeholder="Name" value={newMenuItem.name} onChange={(e)=>setNewMenuItem(s=>({...s,name:e.target.value}))} />
                <input placeholder="Price (e.g. 9.50)" value={newMenuItem.price} onChange={(e)=>setNewMenuItem(s=>({...s,price:e.target.value}))} />
                <input placeholder="Category" value={newMenuItem.category} onChange={(e)=>setNewMenuItem(s=>({...s,category:e.target.value}))} />
                <button onClick={createMenu}>Add menu item</button>
              </div>

              <h4 style={{marginTop:12}}>Items</h4>
              <ul>
                {menu.map(m => (
                  <li key={m.id} style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}>
                    <span>{m.name} — {(m.price_cents/100).toFixed(2)} ({m.category})</span>
                    <div>
                      <button onClick={()=>deleteMenu(m.id)} style={{marginLeft:8}}>Delete</button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
          </aside>
        </div>
      ) : (
        // Landing / login view: only show two big choices and the selected login form
        <div className="landing" style={{display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',height:'70vh',gap:20}}>
          <div style={{display:'flex',gap:40}}>
            <button onClick={()=>{setMode('waiter'); setRole('waiter')}} style={{padding:30,fontSize:22,borderRadius:12,width:260}}>Login as Waiter</button>
            <button onClick={()=>{setMode('manager'); setRole('manager')}} style={{padding:30,fontSize:22,borderRadius:12,width:260}}>Login as Manager</button>
          </div>
          {mode === 'manager' && (
            <div style={{marginTop:20}}>
              <div style={{marginBottom:8}}>Manager pass:</div>
              <input placeholder="Enter manager pass" value={managerPassword} onChange={e=>setManagerPassword(e.target.value)} />
              <button onClick={createSession} style={{marginLeft:8}}>Create Session</button>
            </div>
          )}
          {mode === 'waiter' && (
            <div style={{marginTop:20}}>
              <div style={{marginBottom:8}}>Session code:</div>
              <input placeholder="Enter session code" value={sessionCodeInput} onChange={e=>setSessionCodeInput(e.target.value)} />
              <button onClick={joinSession} style={{marginLeft:8}}>Join</button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
