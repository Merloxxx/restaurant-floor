import React, { useRef, useState, useEffect } from 'react'

const BASE_W = 520
const BASE_H = 360

export default function TableMap({ tables, onSelect, onMove }) {
  const wrapRef = useRef(null)
  const [size, setSize] = useState({ w: BASE_W, h: BASE_H })
  const [drag, setDrag] = useState(null)
  const lastDragRef = useRef(0)

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect()
      setSize({ w: r.width, h: r.height })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    function onMoveDoc(e) {
      if (!drag) return
      const { id, startX, startY, origX, origY } = drag
      const dx = e.clientX - startX
      const dy = e.clientY - startY
      const newLeft = origX + dx
      const newTop = origY + dy
      setDrag(d => ({ ...d, x: newLeft, y: newTop }))
    }
    function onUp(e) {
      if (!drag) return
      // decide whether this was a real drag or just a click (tiny movement)
      const rect = wrapRef.current.getBoundingClientRect()
      const moved = Math.hypot((drag.x - drag.origX) || 0, (drag.y - drag.origY) || 0)
      const CLICK_THRESHOLD = 6
      if (moved < CLICK_THRESHOLD) {
        // treat as click: find table and call onSelect
        const table = (typeof tables !== 'undefined' ? tables : []) .find(t => t.id === drag.id)
        onSelect && onSelect(table || null)
        setDrag(null)
        return
      }
      // convert to base coordinates and persist
      const scaleX = BASE_W / rect.width
      const scaleY = BASE_H / rect.height
      const xRel = (drag.x - rect.left) * scaleX
      const yRel = (drag.y - rect.top) * scaleY
      onMove && onMove(drag.id, Math.round(xRel), Math.round(yRel))
      setDrag(null)
      lastDragRef.current = Date.now()
    }
    window.addEventListener('mousemove', onMoveDoc)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMoveDoc)
      window.removeEventListener('mouseup', onUp)
    }
  }, [drag, onMove])

  function startDrag(e, t) {
    const rect = wrapRef.current.getBoundingClientRect()
    const scaleX = rect.width / BASE_W
    const scaleY = rect.height / BASE_H
    const left = rect.left + (t.x || 0) * (rect.width / BASE_W)
    const top = rect.top + (t.y || 0) * (rect.height / BASE_H)
    setDrag({ id: t.id, startX: e.clientX, startY: e.clientY, origX: left, origY: top, x: left, y: top })
  }

  return (
    <div className="map-wrapper" ref={wrapRef}>
      <div className="map-toolbar">
        <div style={{fontWeight:700}}>Floor Plan</div>
        <div style={{color:'#6b6f76'}}>Drag tables to reposition</div>
      </div>
      <div style={{position:'relative',flex:1}}>
        {tables.map((t) => {
          const rectW = size.w
          const rectH = size.h
          const left = ((t.x || 0) / BASE_W) * rectW
          const top = ((t.y || 0) / BASE_H) * rectH
          const isDragging = drag && drag.id === t.id
          const style = {
            position: 'absolute',
            left: isDragging ? drag.x - (wrapRef.current?.getBoundingClientRect().left||0) : left,
            top: isDragging ? drag.y - (wrapRef.current?.getBoundingClientRect().top||0) : top,
            zIndex: isDragging ? 999 : 1,
            cursor: 'grab'
          }
          return (
            <div key={t.id} className={`table ${t.status}`} style={style} onMouseDown={(e)=>startDrag(e,t)} onClick={(e) => { if (Date.now() - lastDragRef.current < 300) return; onSelect && onSelect(t) }}>
              <div className="table-badge">{t.capacity ? `${t.capacity}p` : '—'}</div>
              <div className="name">{t.name}</div>
              <div className="meta"><span className={`status-dot status-${t.status}`}></span>{t.status}</div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
