
const express = require("express");
const cors = require("cors");
const http = require("http");
const { Server } = require("socket.io");
const Database = require("better-sqlite3");
const { v4: uuid } = require("uuid");

const PORT = process.env.PORT || 4000;
const DB_PATH = process.env.DB_PATH || "db.sqlite";

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" },
  transports: ["websocket", "polling"],
});

const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");

// DB schema
db.exec(`
CREATE TABLE IF NOT EXISTS tables (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'free'
);

CREATE TABLE IF NOT EXISTS menu_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  category TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  name TEXT,
  started INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  table_id TEXT NOT NULL,
  is_open INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE TABLE IF NOT EXISTS ticket_items (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL,
  menu_item_id TEXT NOT NULL,
  qty INTEGER NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);
`);

// ensure `capacity` column exists on `tables` (adds default 4 for existing rows)
try {
  const info = db.prepare("PRAGMA table_info(tables)").all();
  if (!info.find(c => c.name === 'capacity')) {
    db.prepare("ALTER TABLE tables ADD COLUMN capacity INTEGER DEFAULT 4").run();
  }
  if (!info.find(c => c.name === 'session_id')) {
    db.prepare("ALTER TABLE tables ADD COLUMN session_id TEXT DEFAULT NULL").run();
  }
} catch (e) {
  console.error('failed to ensure capacity column', e && e.message ? e.message : e)
}

// Seed data
if (db.prepare("SELECT COUNT(*) as c FROM tables").get().c === 0) {
  const ins = db.prepare("INSERT INTO tables(id,name,x,y,status,capacity) VALUES (?,?,?,?,?,?)");
  for (let i = 1; i <= 12; i++) {
    ins.run(
      uuid(),
      `T${i}`,
      50 + (i % 4) * 130,
      50 + Math.floor((i - 1) / 4) * 120,
      "free",
      4
    );
  }
}

if (db.prepare("SELECT COUNT(*) as c FROM menu_items").get().c === 0) {
  const ins = db.prepare("INSERT INTO menu_items VALUES (?,?,?,?)");
  [
    ["Water", 200, "Drinks"],
    ["Coke", 350, "Drinks"],
    ["Beer", 500, "Drinks"],
    ["Pizza", 900, "Food"],
    ["Pasta", 1100, "Food"],
    ["Tiramisu", 600, "Dessert"],
  ].forEach(([n, p, c]) => ins.run(uuid(), n, p, c));
}

// ensure menu_items has session_id column
try {
  const mi = db.prepare("PRAGMA table_info(menu_items)").all();
  if (!mi.find(c => c.name === 'session_id')) {
    db.prepare("ALTER TABLE menu_items ADD COLUMN session_id TEXT DEFAULT NULL").run();
  }
} catch (e) {
  console.error('failed to ensure menu_items session_id', e && e.message ? e.message : e)
}

function getSessionByCode(code) {
  if (!code) return null
  return db.prepare('SELECT * FROM sessions WHERE code = ?').get(code)
}

function tables() {
  return db.prepare("SELECT * FROM tables").all();
}

function tablesForSession(code) {
  if (!code) return db.prepare("SELECT * FROM tables WHERE session_id IS NULL").all();
  const s = getSessionByCode(code)
  if (!s) return []
  return db.prepare("SELECT * FROM tables WHERE session_id = ?").all(s.id)
}

function openTicket(tableId) {
  let t = db.prepare("SELECT * FROM tickets WHERE table_id=? AND is_open=1").get(tableId);
  if (t) return t;
  const id = uuid();
  db.prepare("INSERT INTO tickets VALUES (?,?,1,datetime('now'),NULL)").run(id, tableId);
  return db.prepare("SELECT * FROM tickets WHERE id=?").get(id);
}

io.on("connection", (socket) => {
  socket.emit("tables:update", tables());
  socket.emit("menu:update", db.prepare("SELECT * FROM menu_items").all());

  socket.on("ticket:addItem", ({ tableId, menuItemId }) => {
    const ticket = openTicket(tableId);
    db.prepare(
      "INSERT INTO ticket_items VALUES (?,?,?,?,?,datetime('now'))"
    ).run(uuid(), ticket.id, menuItemId, 1, "");
    db.prepare("UPDATE tables SET status='ordering' WHERE id=?").run(tableId);
    io.emit("tables:update", tables());
    io.emit("ticket:update", { tableId });
  });

  socket.on('ticket:removeItem', ({ tableId, menuItemId }) => {
    const t = db.prepare('SELECT * FROM tickets WHERE table_id=? AND is_open=1').get(tableId);
    if (!t) return;
    // remove one matching ticket_items row for this ticket and menu item
    const ti = db.prepare('SELECT id FROM ticket_items WHERE ticket_id=? AND menu_item_id=? LIMIT 1').get(t.id, menuItemId);
    if (!ti) return;
    db.prepare('DELETE FROM ticket_items WHERE id=?').run(ti.id);
    // if no more items, update table status to free
    const remaining = db.prepare('SELECT COUNT(*) as c FROM ticket_items WHERE ticket_id=?').get(t.id).c;
    if (remaining === 0) db.prepare("UPDATE tables SET status='free' WHERE id=?").run(tableId);
    io.emit('tables:update', tables());
    io.emit('ticket:update', { tableId });
  });

  socket.on("ticket:close", ({ tableId }) => {
    db.prepare("UPDATE tickets SET is_open=0 WHERE table_id=?").run(tableId);
    db.prepare("UPDATE tables SET status='free' WHERE id=?").run(tableId);
    io.emit("tables:update", tables());
    io.emit("ticket:update", { tableId });
  });
});

app.get("/api/table/:id/ticket", (req, res) => {
  const t = db.prepare("SELECT * FROM tickets WHERE table_id=? AND is_open=1").get(req.params.id);
  if (!t) return res.json({ items: [] });
  const items = db.prepare(`
    SELECT ti.id, mi.id as menu_item_id, mi.name, mi.price_cents, ti.qty
    FROM ticket_items ti
    JOIN menu_items mi ON mi.id = ti.menu_item_id
    WHERE ti.ticket_id=?
  `).all(t.id);
  res.json({ items });
});

// Menu management API (CRUD) - used by Manager UI
app.get('/api/menu', (req, res) => {
  const { sessionCode } = req.query
  if (!sessionCode) {
    return res.json(db.prepare('SELECT * FROM menu_items WHERE session_id IS NULL').all())
  }
  const s = getSessionByCode(sessionCode)
  if (!s) return res.status(404).json({ error: 'session not found' })
  // merge global items and session-specific items
  const items = db.prepare('SELECT * FROM menu_items WHERE session_id IS NULL OR session_id = ?').all(s.id)
  res.json(items)
});

app.post('/api/menu', (req, res) => {
  const { name, price_cents, category } = req.body;
  if (!name || typeof price_cents !== 'number' || !category) return res.status(400).json({ error: 'invalid' });
  const id = uuid();
  const sessionId = req.body.sessionId || null
  if (sessionId) {
    db.prepare('INSERT INTO menu_items(id,name,price_cents,category,session_id) VALUES (?,?,?,?,?)').run(id, name, price_cents, category, sessionId);
  } else {
    db.prepare('INSERT INTO menu_items VALUES (?,?,?,?)').run(id, name, price_cents, category);
  }
  const menu = db.prepare('SELECT * FROM menu_items').all();
  io.emit('menu:update', menu);
  res.json({ id, name, price_cents, category });
});

app.put('/api/menu/:id', (req, res) => {
  const { id } = req.params;
  const { name, price_cents, category } = req.body;
  if (!name || typeof price_cents !== 'number' || !category) return res.status(400).json({ error: 'invalid' });
  db.prepare('UPDATE menu_items SET name=?, price_cents=?, category=? WHERE id=?').run(name, price_cents, category, id);
  const menu = db.prepare('SELECT * FROM menu_items').all();
  io.emit('menu:update', menu);
  res.json({ id, name, price_cents, category });
});

app.delete('/api/menu/:id', (req, res) => {
  const { id } = req.params;
  db.prepare('DELETE FROM menu_items WHERE id=?').run(id);
  const menu = db.prepare('SELECT * FROM menu_items').all();
  io.emit('menu:update', menu);
  res.json({ ok: true });
});

// Tables API - allow manager to list and create tables
app.get('/api/tables', (req, res) => {
  const { sessionCode } = req.query
  if (!sessionCode) return res.json(db.prepare('SELECT * FROM tables WHERE session_id IS NULL').all())
  const s = getSessionByCode(sessionCode)
  if (!s) return res.status(404).json({ error: 'session not found' })
  return res.json(db.prepare('SELECT * FROM tables WHERE session_id = ?').all(s.id))
});

app.post('/api/tables', (req, res) => {
  const { name, x, y, status } = req.body || {};
  if (!name) return res.status(400).json({ error: 'name required' });
  // if x/y not provided, place table in next grid slot
  const count = db.prepare('SELECT COUNT(*) as c FROM tables').get().c;
  const cols = 4;
  const spacingX = 130;
  const spacingY = 120;
  const baseX = 50;
  const baseY = 50;
  const nx = Number.isFinite(Number(x)) ? Number(x) : baseX + (count % cols) * spacingX;
  const ny = Number.isFinite(Number(y)) ? Number(y) : baseY + Math.floor(count / cols) * spacingY;
  const st = status || 'free';
  const id = uuid();
  const sessionCode = req.body.sessionCode || null
  if (sessionCode) {
    const s = getSessionByCode(sessionCode)
    if (!s) return res.status(404).json({ error: 'session not found' })
    db.prepare('INSERT INTO tables(id,name,x,y,status,capacity,session_id) VALUES (?,?,?,?,?,?,?)').run(id, name, nx, ny, st, Number(req.body.capacity || 4), s.id);
  } else {
    db.prepare('INSERT INTO tables(id,name,x,y,status,capacity) VALUES (?,?,?,?,?,?)').run(id, name, nx, ny, st, Number(req.body.capacity || 4));
  }
  io.emit('tables:update', tables());
  res.json({ id, name, x: nx, y: ny, status: st });
});

// update table position or attributes
app.put('/api/tables/:id', (req, res) => {
  const { id } = req.params;
  const { x, y, name, capacity, status } = req.body || {};
  const t = db.prepare('SELECT * FROM tables WHERE id=?').get(id);
  if (!t) return res.status(404).json({ error: 'not found' });
  const nx = typeof x !== 'undefined' ? Number(x) : t.x;
  const ny = typeof y !== 'undefined' ? Number(y) : t.y;
  const nn = typeof name !== 'undefined' ? name : t.name;
  const nc = typeof capacity !== 'undefined' ? Number(capacity) : (t.capacity || 4);
  const ns = typeof status !== 'undefined' ? status : t.status;
  db.prepare('UPDATE tables SET name=?, x=?, y=?, status=?, capacity=? WHERE id=?').run(nn, nx, ny, ns, nc, id);
  io.emit('tables:update', tables());
  res.json({ ok: true });
});

// delete table
app.delete('/api/tables/:id', (req, res) => {
  const { id } = req.params;
  db.prepare('DELETE FROM tables WHERE id=?').run(id);
  io.emit('tables:update', tables());
  res.json({ ok: true });
});

// HTTP fallback: add an item to a table's ticket (used if socket isn't available)
app.post('/api/table/:id/ticket/add', (req, res) => {
  const tableId = req.params.id;
  const { menuItemId } = req.body;
  if (!menuItemId) return res.status(400).json({ error: 'menuItemId required' });
  const ticket = openTicket(tableId);
  db.prepare("INSERT INTO ticket_items VALUES (?,?,?,?,?,datetime('now'))").run(uuid(), ticket.id, menuItemId, 1, '');
  db.prepare("UPDATE tables SET status='ordering' WHERE id=?").run(tableId);
  io.emit('tables:update', tables());
  io.emit('ticket:update', { tableId });
  res.json({ ok: true });
});

// add a custom item to a table (creates a menu item scoped to session if provided)
app.post('/api/table/:id/ticket/add-custom', (req, res) => {
  const tableId = req.params.id;
  const { name, price_cents, category, sessionCode } = req.body;
  if (!name || typeof price_cents !== 'number') return res.status(400).json({ error: 'name and price_cents required' });
  // optionally bind menu item to a session
  let sessionId = null
  if (sessionCode) {
    const s = getSessionByCode(sessionCode)
    if (!s) return res.status(404).json({ error: 'session not found' })
    sessionId = s.id
  }
  const menuId = uuid()
  if (sessionId) {
    db.prepare('INSERT INTO menu_items(id,name,price_cents,category,session_id) VALUES (?,?,?,?,?)').run(menuId, name, price_cents, category || 'Custom', sessionId)
  } else {
    db.prepare('INSERT INTO menu_items VALUES (?,?,?,?)').run(menuId, name, price_cents, category || 'Custom')
  }
  const ticket = openTicket(tableId);
  db.prepare("INSERT INTO ticket_items VALUES (?,?,?,?,?,datetime('now'))").run(uuid(), ticket.id, menuId, 1, '');
  db.prepare("UPDATE tables SET status='ordering' WHERE id=?").run(tableId);
  io.emit('tables:update', tables());
  io.emit('ticket:update', { tableId });
  res.json({ ok: true });
});

// Sessions API
app.post('/api/sessions', (req, res) => {
  const { password, name } = req.body || {}
  if (!password || password !== 'Tenchio') return res.status(403).json({ error: 'invalid manager password' })
  const id = uuid()
  const code = Math.random().toString(36).substring(2,8).toUpperCase()
  const now = new Date().toISOString()
  db.prepare('INSERT INTO sessions(id,code,name,started,created_at) VALUES (?,?,?,?,?)').run(id, code, name || null, 0, now)
  res.json({ id, code, name: name || null, started: 0, created_at: now })
})

app.get('/api/sessions/:code', (req, res) => {
  const s = getSessionByCode(req.params.code)
  if (!s) return res.status(404).json({ error: 'not found' })
  res.json(s)
})

app.post('/api/sessions/:code/start', (req, res) => {
  const s = getSessionByCode(req.params.code)
  if (!s) return res.status(404).json({ error: 'not found' })
  db.prepare('UPDATE sessions SET started=1 WHERE id=?').run(s.id)
  const ns = db.prepare('SELECT * FROM sessions WHERE id=?').get(s.id)
  res.json(ns)
})

server.listen(PORT, () => {
  console.log(`Backend running on http://localhost:${PORT}`);
});


