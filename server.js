import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import multer from 'multer';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import Razorpay from 'razorpay';
import { rateLimit } from 'express-rate-limit';
import fs from "fs";
import path from "path";

const { Pool } = pg;
const app = express();
app.set("trust proxy", 1);
const uploadDir = path.join(process.cwd(), "uploads");

if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 10000;
const JWT_SECRET = process.env.JWT_SECRET;
if (!process.env.DATABASE_URL || !JWT_SECRET || !process.env.ADMIN_PASSWORD) {
  console.error('Missing DATABASE_URL, JWT_SECRET or ADMIN_PASSWORD environment variable.');
  process.exit(1);
}
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PG_SSL === 'true' ? { rejectUnauthorized: false } : undefined });
const razorpay = process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET
  ? new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET }) : null;

app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));

await pool.query(`CREATE TABLE IF NOT EXISTS products (
 id SERIAL PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', price NUMERIC(12,2) NOT NULL,
 mrp NUMERIC(12,2), category TEXT NOT NULL DEFAULT 'Fashion', image TEXT NOT NULL DEFAULT '', stock INTEGER NOT NULL DEFAULT 0,
 active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW());
CREATE TABLE IF NOT EXISTS orders (
 id BIGSERIAL PRIMARY KEY, customer_name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT DEFAULT '', address TEXT NOT NULL,
 items JSONB NOT NULL, total NUMERIC(12,2) NOT NULL, payment_method TEXT NOT NULL, payment_status TEXT NOT NULL DEFAULT 'Pending',
 status TEXT NOT NULL DEFAULT 'Placed', razorpay_order_id TEXT, created_at TIMESTAMPTZ DEFAULT NOW());`);

const storage = multer.diskStorage({
 destination: (_req, _file, cb) => cb(null, path.join(__dirname, 'uploads')),
 filename: (_req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(5).toString('hex')}${path.extname(file.originalname).toLowerCase()}`)
});
const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 }, fileFilter: (_req, file, cb) => {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) return cb(new Error('Only JPG, PNG and WEBP images are allowed.'));
  cb(null, true);
}});
function adminAuth(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  try { const data = jwt.verify(token, JWT_SECRET); if (data.role !== 'admin') throw new Error(); req.admin = true; next(); }
  catch { return res.status(401).json({ error: 'Please login as admin.' }); }
}
const money = n => Math.round(Number(n) * 100) / 100;

app.post('/api/admin/login', async (req, res) => {
  const { email, password } = req.body || {};
  const validEmail = String(email || '').toLowerCase() === String(process.env.ADMIN_EMAIL || 'admin@fashionhub.in').toLowerCase();
  // Constant-time comparison for the configured admin password.
  const expected = Buffer.from(String(process.env.ADMIN_PASSWORD)); const supplied = Buffer.from(String(password || ''));
  const passOK = expected.length === supplied.length && crypto.timingSafeEqual(expected, supplied);
  if (!validEmail || !passOK) return res.status(401).json({ error: 'Email or password is incorrect.' });
  res.json({ token: jwt.sign({ role: 'admin' }, JWT_SECRET, { expiresIn: '12h' }) });
});
app.get('/api/products', async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM products WHERE active=TRUE ORDER BY created_at DESC'); res.json(rows);
});
app.post('/api/admin/products', adminAuth, upload.single('image'), async (req, res) => {
  const { name, description = '', price, mrp, category = 'Fashion', stock = 0 } = req.body;
  if (!name || !Number.isFinite(Number(price)) || Number(price) < 0) return res.status(400).json({ error: 'Product name and valid price are required.' });
  const image = req.file ? `/uploads/${req.file.filename}` : String(req.body.imageUrl || '');
  const { rows } = await pool.query('INSERT INTO products(name,description,price,mrp,category,image,stock) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *', [name, description, money(price), mrp ? money(mrp) : null, category, image, Math.max(0, Number.parseInt(stock, 10) || 0)]);
  res.status(201).json(rows[0]);
});
app.put('/api/admin/products/:id', adminAuth, upload.single('image'), async (req, res) => {
  const { name, description = '', price, mrp, category = 'Fashion', stock = 0, imageUrl = '' } = req.body;
  const image = req.file ? `/uploads/${req.file.filename}` : imageUrl;
  const { rows } = await pool.query('UPDATE products SET name=$1,description=$2,price=$3,mrp=$4,category=$5,image=COALESCE(NULLIF($6,\'\'),image),stock=$7 WHERE id=$8 RETURNING *', [name, description, money(price), mrp ? money(mrp) : null, category, image, Math.max(0, Number.parseInt(stock, 10) || 0), req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: 'Product not found.' }); res.json(rows[0]);
});
app.delete('/api/admin/products/:id', adminAuth, async (req, res) => { await pool.query('UPDATE products SET active=FALSE WHERE id=$1', [req.params.id]); res.json({ success: true }); });

async function validateItems(items) {
  if (!Array.isArray(items) || !items.length) throw new Error('Your cart is empty.');
  const ids = items.map(x => Number(x.id));
  const { rows } = await pool.query('SELECT id,name,price,stock FROM products WHERE active=TRUE AND id=ANY($1::int[])', [ids]);
  const map = new Map(rows.map(p => [Number(p.id), p])); let total = 0;
  const normalized = items.map(x => { const p = map.get(Number(x.id)); const qty = Math.max(1, Math.min(20, Number.parseInt(x.qty, 10) || 1)); if (!p || p.stock < qty) throw new Error(`Product unavailable or insufficient stock: ${p?.name || 'item'}`); total += Number(p.price) * qty; return { id: Number(p.id), name: p.name, price: Number(p.price), qty }; });
  return { normalized, total: money(total) };
}
app.post('/api/orders', async (req, res) => {
  try {
    const { customer_name, phone, email = '', address, items, payment_method } = req.body || {};
    if (!customer_name || !/^\+?[0-9\s-]{10,15}$/.test(phone || '') || !address) return res.status(400).json({ error: 'Please enter your name, valid phone number and full address.' });
    if (!['COD', 'ONLINE'].includes(payment_method)) return res.status(400).json({ error: 'Choose COD or Online payment.' });
    const { normalized, total } = await validateItems(items);
    let razorpayOrderId = null;
    if (payment_method === 'ONLINE') {
      if (!razorpay) return res.status(503).json({ error: 'Online payment is not configured yet. Please choose Cash on Delivery.' });
      const rp = await razorpay.orders.create({ amount: Math.round(total * 100), currency: 'INR', receipt: `fh_${Date.now()}` }); razorpayOrderId = rp.id;
    }
    const { rows } = await pool.query('INSERT INTO orders(customer_name,phone,email,address,items,total,payment_method,payment_status,razorpay_order_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,status,total', [customer_name, phone, email, address, JSON.stringify(normalized), total, payment_method, payment_method === 'COD' ? 'Pending' : 'Awaiting payment', razorpayOrderId]);
    res.status(201).json({ order: rows[0], razorpayOrderId, razorpayKeyId: process.env.RAZORPAY_KEY_ID || null });
  } catch (e) { res.status(400).json({ error: e.message || 'Could not place order.' }); }
});
app.post('/api/payments/verify', async (req, res) => {
  const { orderId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
  const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET || '').update(`${razorpay_order_id}|${razorpay_payment_id}`).digest('hex');
  const actual = Buffer.from(String(razorpay_signature || '')); const expectedBuf = Buffer.from(expected);
  if (!razorpay || actual.length !== expectedBuf.length || !crypto.timingSafeEqual(expectedBuf, actual)) return res.status(400).json({ error: 'Payment verification failed.' });
  await pool.query("UPDATE orders SET payment_status='Paid' WHERE id=$1 AND razorpay_order_id=$2", [orderId, razorpay_order_id]); res.json({ success: true });
});
app.get('/api/orders/:id', async (req, res) => {
  const { rows } = await pool.query('SELECT id,status,payment_status,payment_method,total,items,created_at FROM orders WHERE id=$1', [req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: 'Order not found.' }); res.json(rows[0]);
});
app.get('/api/admin/orders', adminAuth, async (_req, res) => { const { rows } = await pool.query('SELECT * FROM orders ORDER BY created_at DESC'); res.json(rows); });
app.patch('/api/admin/orders/:id/status', adminAuth, async (req, res) => {
  const allowed = ['Confirmed','Packing','Shipped','Out for Delivery','Delivered','Cancelled','Return Requested','Returned'];
  if (!allowed.includes(req.body.status)) return res.status(400).json({ error: 'Invalid order status.' });
  const { rows } = await pool.query('UPDATE orders SET status=$1 WHERE id=$2 RETURNING *', [req.body.status, req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: 'Order not found.' }); res.json(rows[0]);
});
app.get('/api/config', (_req, res) => res.json({ razorpayEnabled: !!razorpay, whatsapp: process.env.ADMIN_WHATSAPP || '' }));
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.use((err, _req, res, _next) => res.status(400).json({ error: err.message || 'Request failed.' }));
app.listen(PORT, () => console.log(`FASHION HUB running on port ${PORT}`));
