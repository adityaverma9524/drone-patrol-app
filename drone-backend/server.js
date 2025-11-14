// server.js - backend with mission complete + delete
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');

const app = express();
app.use(express.json());
app.use(require('cors')());

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

const HISTORY_FILE = './history.json';
function loadHistory() {
  try { return JSON.parse(fs.readFileSync(HISTORY_FILE)); } catch (e) { return []; }
}
function saveHistory(h) {
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(h, null, 2));
}

// ensure file exists
if (!fs.existsSync(HISTORY_FILE)) saveHistory([]);

io.on('connection', socket => { 
  console.log('socket connected', socket.id);
  socket.on('disconnect', () => console.log('socket disconnected', socket.id));
});

// Launch: create mission with id and status "running"
app.post('/launch', (req, res) => {
  const { lat, lng, radius, duration, altitude } = req.body;
  const id = uuidv4();
  const startTime = new Date().toISOString();
  // store plannedDuration (minutes) and startTime
  const mission = { id, lat, lng, radius, duration, altitude, startTime, status: 'running' };
  const h = loadHistory();
  h.unshift(mission);
  saveHistory(h);
  io.emit('launch', mission);
  res.json({ status: 'ok', mission });
});

// Complete mission: mark mission complete and add endTime and actualDuration (min)
app.post('/complete', (req, res) => {
  const { id, endLat, endLng, actualDurationMin } = req.body;
  const h = loadHistory();
  const idx = h.findIndex(m => m.id === id);
  if (idx === -1) return res.status(404).json({ error: 'mission not found' });
  h[idx].status = 'completed';
  h[idx].endTime = new Date().toISOString();
  if (endLat !== undefined) h[idx].endLat = endLat;
  if (endLng !== undefined) h[idx].endLng = endLng;
  if (actualDurationMin !== undefined) h[idx].actualDurationMin = actualDurationMin;
  saveHistory(h);
  io.emit('complete', h[idx]);
  res.json({ status: 'ok', mission: h[idx] });
});

// Return endpoint (keeps old contract)
app.post('/return', (req, res) => {
  // emit to connected clients; frontend should also call /complete with id
  io.emit('return', { reason: req.body.reason || 'manual' });
  res.json({ status: 'ok' });
});

// delete mission
app.delete('/delete/:id', (req, res) => {
  const id = req.params.id;
  const h = loadHistory();
  const newH = h.filter(m => m.id !== id);
  saveHistory(newH);
  res.json({ status: 'ok' });
});

app.get('/history', (req, res) => res.json(loadHistory()));

app.post('/clear_history', (req,res) => { saveHistory([]); res.json({status:'ok'}); });

app.get('/emit_test', (req,res) => {
  const sample = { lat: 37.78825, lon: -122.4324, count: 5, note: 'test crowd' };
  io.emit('suspicious', sample);
  res.send('emitted');
});

const PORT = 3000;
server.listen(PORT, '0.0.0.0', () => console.log(`Server running on http://172.16.38.9:3000`));