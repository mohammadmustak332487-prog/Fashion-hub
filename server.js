import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { fileURLToPath } from 'url';
import multer from 'multer';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import { promisify } from 'util';
import { rateLimit } from 'express-rate-limit';

const { Pool } = pg;
const app = express();
app.set('trust proxy', 1);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uploadDir = path.join(__dirname, 'uploads');
fs.mkdirSync(uploadDir, { recursive: true });
const PORT = process.env.PORT || 10000;
const JWT_SECRET = process.env.JWT_SECRET;
if (!process.env.DATABASE_URL || !JWT_SECRET || !process.env.ADMIN_PASSWORD) {
  console.error('Missing DATABASE_URL, JWT_SECRET or ADMIN_PASSWORD environment variable.'); process.exit(1);
}
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PG_SSL === 'true' ? { rejectUnauthorized: false } : undefined });
const gmailConfigured = Boolean(process.env.GMAIL_CLIENT_ID && process.env.GMAIL_CLIENT_SECRET && process.env.GMAIL_REFRESH_TOKEN && process.env.GMAIL_SENDER);
async function sendGmail(to, subject, textBody, htmlBody) {
  if (!gmailConfigured) throw new Error('Gmail API is not configured. Add GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN and GMAIL_SENDER in Render Environment.');
  // Refresh a short-lived Google OAuth access token over HTTPS (port 443).
  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: process.env.GMAIL_CLIENT_ID, client_secret: process.env.GMAIL_CLIENT_SECRET, refresh_token: process.env.GMAIL_REFRESH_TOKEN, grant_type: 'refresh_token' })
  });
  const tokenData = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || !tokenData.access_token) {
    console.error('Google OAuth token error:', tokenData.error || tokenResponse.status);
    throw new Error('Could not authorize Gmail API. Check Google OAuth credentials and refresh token.');
  }
  const clean = value => String(value).replace(/[\r\n]+/g, ' ').trim();
  const boundary = 'fh_' + crypto.randomBytes(12).toString('hex');
  const mime = [
    `From: FASHION HUB <${clean(process.env.GMAIL_SENDER)}>`, `To: ${clean(to)}`,
    `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
    'MIME-Version: 1.0', `Content-Type: multipart/alternative; boundary="${boundary}"`, '',
    `--${boundary}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', Buffer.from(textBody, 'utf8').toString('base64'),
    `--${boundary}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', Buffer.from(htmlBody, 'utf8').toString('base64'),
    `--${boundary}--`, ''
  ].join('\r\n');
  const raw = Buffer.from(mime, 'utf8').toString('base64url');
  const sendResponse = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST', headers: { Authorization: `Bearer ${tokenData.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw })
  });
  if (!sendResponse.ok) {
    const details = await sendResponse.json().catch(() => ({}));
    console.error('Gmail send error:', details.error?.message || sendResponse.status);
    throw new Error('Gmail could not send the reset email. Check Gmail API permissions and sender account.');
  }
  return sendResponse.json();
}
app.use(cors()); app.use(express.json({ limit: '1mb' }));
app.use('/uploads', express.static(uploadDir)); app.use(express.static(path.join(__dirname, 'public')));
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));

await pool.query(`
CREATE TABLE IF NOT EXISTS users (id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, phone TEXT DEFAULT '', password_hash TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW());
CREATE TABLE IF NOT EXISTS products (id SERIAL PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', price NUMERIC(12,2) NOT NULL, mrp NUMERIC(12,2), category TEXT NOT NULL DEFAULT 'Fashion', image TEXT NOT NULL DEFAULT '', images JSONB NOT NULL DEFAULT '[]'::jsonb, stock INTEGER NOT NULL DEFAULT 0, active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW());
ALTER TABLE products ADD COLUMN IF NOT EXISTS images JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE products ADD COLUMN IF NOT EXISTS sizes TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS colors TEXT NOT NULL DEFAULT '';
UPDATE products SET images=jsonb_build_array(image) WHERE image<>'' AND images='[]'::jsonb;
CREATE TABLE IF NOT EXISTS orders (id BIGSERIAL PRIMARY KEY, user_id BIGINT REFERENCES users(id), customer_name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT DEFAULT '', address TEXT NOT NULL, items JSONB NOT NULL, total NUMERIC(12,2) NOT NULL, payment_method TEXT NOT NULL, payment_status TEXT NOT NULL DEFAULT 'Pending', status TEXT NOT NULL DEFAULT 'Placed', created_at TIMESTAMPTZ DEFAULT NOW());
ALTER TABLE orders ADD COLUMN IF NOT EXISTS user_id BIGINT REFERENCES users(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS stage_history JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS upi_utr TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_verified_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_proof TEXT NOT NULL DEFAULT '';
UPDATE orders SET stage_history = jsonb_build_array(jsonb_build_object('status','Placed','at',created_at)) WHERE stage_history='[]'::jsonb;
CREATE TABLE IF NOT EXISTS password_resets (id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE, token_hash TEXT NOT NULL UNIQUE, expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW());
CREATE INDEX IF NOT EXISTS password_resets_user_id_idx ON password_resets(user_id);
CREATE TABLE IF NOT EXISTS contact_messages (id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, message TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'New', created_at TIMESTAMPTZ DEFAULT NOW());
`);
const upload = multer({ storage: multer.memoryStorage(), limits:{fileSize:5*1024*1024}, fileFilter:(_r,f,cb)=>['image/jpeg','image/png','image/webp'].includes(f.mimetype)?cb(null,true):cb(new Error('Only JPG, PNG and WEBP images are allowed.')) });
async function storeImage(file) {
  if (!file) return '';
  const cloud = process.env.CLOUDINARY_CLOUD_NAME, key = process.env.CLOUDINARY_API_KEY, secret = process.env.CLOUDINARY_API_SECRET;
  if (cloud && key && secret) {
    const timestamp = Math.floor(Date.now()/1000);
    const folder = 'fashion-hub';
    const signature = crypto.createHash('sha1').update(`folder=${folder}&timestamp=${timestamp}${secret}`).digest('hex');
    const form = new FormData(); form.append('file', new Blob([file.buffer], {type:file.mimetype}), file.originalname); form.append('api_key',key); form.append('timestamp',String(timestamp)); form.append('folder',folder); form.append('signature',signature);
    const response = await fetch(`https://api.cloudinary.com/v1_1/${cloud}/image/upload`,{method:'POST',body:form}); const data=await response.json().catch(()=>({}));
    if(!response.ok || !data.secure_url) throw new Error(data.error?.message || 'Cloud image upload failed.'); return data.secure_url;
  }
  throw new Error('Persistent photo storage is not configured. Add CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET in Render Environment before uploading photos.');
}
const money=n=>Math.round(Number(n)*100)/100;
function sign(payload){return jwt.sign(payload,JWT_SECRET,{expiresIn:'7d'});}
function auth(req,res,next){try{const t=(req.headers.authorization||'').replace(/^Bearer\s+/i,'');req.user=jwt.verify(t,JWT_SECRET);next();}catch{return res.status(401).json({error:'Please login again.'});}}
function adminAuth(req,res,next){auth(req,res,()=>{if(req.user.role!=='admin')return res.status(403).json({error:'Admin access only.'});next();});}
function hashPassword(password,salt=crypto.randomBytes(16).toString('hex')){const hash=crypto.scryptSync(password,salt,64).toString('hex');return `${salt}:${hash}`;}
function checkPassword(password,stored){const [salt,hash]=String(stored).split(':');const actual=crypto.scryptSync(password,salt,64);const expected=Buffer.from(hash,'hex');return actual.length===expected.length&&crypto.timingSafeEqual(actual,expected);}
app.post('/api/auth/signup',async(req,res)=>{try{const {name,email,phone='',password}=req.body||{};const e=String(email||'').trim().toLowerCase();if(!name||!/^\S+@\S+\.\S+$/.test(e)||String(password||'').length<8)return res.status(400).json({error:'Name, valid email and password (minimum 8 characters) are required.'});const {rows}=await pool.query('INSERT INTO users(name,email,phone,password_hash) VALUES($1,$2,$3,$4) RETURNING id,name,email,phone',[String(name).trim(),e,String(phone),hashPassword(password)]);res.status(201).json({token:sign({role:'customer',id:rows[0].id}),user:rows[0]});}catch(e){res.status(400).json({error:e.code==='23505'?'This email is already registered.':e.message});}});
app.post('/api/auth/login',async(req,res)=>{const email=String(req.body?.email||'').trim().toLowerCase();const {rows}=await pool.query('SELECT * FROM users WHERE email=$1',[email]);if(!rows[0]||!checkPassword(String(req.body?.password||''),rows[0].password_hash))return res.status(401).json({error:'Email or password is incorrect.'});const u=rows[0];res.json({token:sign({role:'customer',id:u.id}),user:{id:u.id,name:u.name,email:u.email,phone:u.phone}});});
// Customer-only password reset. Admin credentials are intentionally not handled here.
app.post('/api/auth/forgot-password', async (req,res)=>{
  try {
    if(!gmailConfigured) return res.status(503).json({error:'Gmail API is not configured yet. Add the four GMAIL_* variables in Render Environment.'});
    const email=String(req.body?.email||'').trim().toLowerCase();
    if(!/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({error:'Enter a valid registered email address.'});
    const {rows}=await pool.query('SELECT id,email,name FROM users WHERE email=$1',[email]);
    // Same response whether the customer exists or not.
    if(rows[0]) {
      const raw=crypto.randomBytes(32).toString('hex');
      const tokenHash=crypto.createHash('sha256').update(raw).digest('hex');
      await pool.query('UPDATE password_resets SET used_at=NOW() WHERE user_id=$1 AND used_at IS NULL',[rows[0].id]);
      await pool.query('INSERT INTO password_resets(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL \'30 minutes\')',[rows[0].id,tokenHash]);
      const base=String(process.env.APP_BASE_URL||'').replace(/\/$/,'');
      if(!base) throw new Error('APP_BASE_URL is not configured.');
      const link=`${base}/reset-password.html?token=${raw}`;
      await sendGmail(rows[0].email,'Reset your FASHION HUB password',`Hello ${rows[0].name},\n\nUse this link to reset your FASHION HUB password. It expires in 30 minutes:\n${link}\n\nIf you did not request this, ignore this email.`,`<p>Hello ${String(rows[0].name).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))},</p><p>Use the button below to reset your FASHION HUB password. This link expires in 30 minutes.</p><p><a href="${link}">Reset Password</a></p><p>If you did not request this, ignore this email.</p>`);
    }
    res.json({message:'If an account exists for that email, a password reset link has been sent.'});
  } catch(e) { console.error('Forgot password error:',e.message); res.status(500).json({error:'Could not send the reset email. Please try again later.'}); }
});
app.post('/api/auth/reset-password', async(req,res)=>{
  const raw=String(req.body?.token||''); const password=String(req.body?.password||'');
  if(!/^[a-f0-9]{64}$/i.test(raw)) return res.status(400).json({error:'This reset link is invalid or expired.'});
  if(password.length<8) return res.status(400).json({error:'New password must be at least 8 characters.'});
  const tokenHash=crypto.createHash('sha256').update(raw).digest('hex');
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const {rows}=await client.query('SELECT id,user_id FROM password_resets WHERE token_hash=$1 AND used_at IS NULL AND expires_at>NOW() FOR UPDATE',[tokenHash]);
    if(!rows[0]) { await client.query('ROLLBACK'); return res.status(400).json({error:'This reset link is invalid or expired.'}); }
    await client.query('UPDATE users SET password_hash=$1 WHERE id=$2',[hashPassword(password),rows[0].user_id]);
    await client.query('UPDATE password_resets SET used_at=NOW() WHERE user_id=$1 AND used_at IS NULL',[rows[0].user_id]);
    await client.query('COMMIT'); res.json({message:'Password updated. You can now sign in.'});
  } catch(e) { await client.query('ROLLBACK'); console.error('Reset password error:',e.message); res.status(500).json({error:'Could not reset password. Please try again.'}); }
  finally { client.release(); }
});
app.get('/api/auth/me',auth,async(req,res)=>{if(req.user.role==='admin')return res.json({role:'admin'});const {rows}=await pool.query('SELECT id,name,email,phone FROM users WHERE id=$1',[req.user.id]);if(!rows[0])return res.status(401).json({error:'Account not found.'});res.json({role:'customer',user:rows[0]});});
app.patch('/api/auth/profile',auth,async(req,res)=>{try{if(req.user.role!=='customer')return res.status(403).json({error:'Customer profile editing is available only for customer accounts.'});const name=String(req.body?.name||'').trim(),phone=String(req.body?.phone||'').trim();if(name.length<2||name.length>80)return res.status(400).json({error:'Name must be between 2 and 80 characters.'});if(phone&&!/^[+]?[0-9][0-9\s-]{8,14}$/.test(phone))return res.status(400).json({error:'Enter a valid phone number.'});const {rows}=await pool.query('UPDATE users SET name=$1,phone=$2 WHERE id=$3 RETURNING id,name,email,phone',[name,phone,req.user.id]);if(!rows[0])return res.status(404).json({error:'Customer account not found.'});res.json({success:true,user:rows[0]});}catch(e){console.error('Profile update failed:',e);res.status(500).json({error:'Could not update profile. Please try again.'});}});
app.post('/api/admin/login',async(req,res)=>{const email=String(req.body?.email||'').toLowerCase();const valid=email===String(process.env.ADMIN_EMAIL||'admin@fashionhub.in').toLowerCase();const expected=Buffer.from(String(process.env.ADMIN_PASSWORD));const supplied=Buffer.from(String(req.body?.password||''));const ok=expected.length===supplied.length&&crypto.timingSafeEqual(expected,supplied);if(!valid||!ok)return res.status(401).json({error:'Admin email or password is incorrect.'});res.json({token:sign({role:'admin'}),user:{role:'admin'}});});
app.get('/api/products',async(_req,res)=>{const {rows}=await pool.query('SELECT * FROM products WHERE active=TRUE ORDER BY created_at DESC');res.json(rows);});
app.post('/api/admin/products',adminAuth,upload.array('images',10),async(req,res)=>{try{const {name,description='',price,mrp,category='Fashion',stock=0,sizes='',colors=''}=req.body;if(!name||!Number.isFinite(Number(price))||Number(price)<0)return res.status(400).json({error:'Product name and valid price are required.'});const files=req.files||[];if(files.length&&!(process.env.CLOUDINARY_CLOUD_NAME&&process.env.CLOUDINARY_API_KEY&&process.env.CLOUDINARY_API_SECRET))return res.status(503).json({error:'Photo storage is not configured. Add CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET in Render Environment, then redeploy. You can publish without photos for now.'});const images=await Promise.all(files.map(storeImage));const image=images[0]||String(req.body.imageUrl||'');if(!images.length&&image)images.push(image);const {rows}=await pool.query('INSERT INTO products(name,description,price,mrp,category,image,images,stock,sizes,colors) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *',[name,description,money(price),mrp?money(mrp):null,category,image,JSON.stringify(images),Math.max(0,parseInt(stock)||0),String(sizes).slice(0,500),String(colors).slice(0,500)]);res.status(201).json(rows[0]);}catch(e){console.error('Publish product error:',e);res.status(500).json({error:e.message||'Could not publish product. Check Render logs.'});}});
app.delete('/api/admin/products/:id',adminAuth,async(req,res)=>{await pool.query('UPDATE products SET active=FALSE WHERE id=$1',[req.params.id]);res.json({success:true});});
app.patch('/api/admin/products/:id',adminAuth,async(req,res)=>{try{const b=req.body||{};const {rows}=await pool.query('UPDATE products SET name=$1,description=$2,price=$3,mrp=$4,category=$5,stock=$6,sizes=$7,colors=$8 WHERE id=$9 AND active=TRUE RETURNING *',[String(b.name||'').trim(),String(b.description||''),money(b.price),b.mrp?money(b.mrp):null,String(b.category||'Fashion'),Math.max(0,parseInt(b.stock)||0),String(b.sizes||'').slice(0,500),String(b.colors||'').slice(0,500),req.params.id]);if(!rows[0])return res.status(404).json({error:'Product not found.'});res.json(rows[0]);}catch(e){res.status(400).json({error:e.message||'Could not update product.'});}});
async function validateItems(items){if(!Array.isArray(items)||!items.length)throw Error('Your cart is empty.');const ids=items.map(x=>Number(x.id));const {rows}=await pool.query('SELECT id,name,price,stock FROM products WHERE active=TRUE AND id=ANY($1::int[])',[ids]);const map=new Map(rows.map(p=>[Number(p.id),p]));let total=0;const normalized=items.map(x=>{const p=map.get(Number(x.id));const qty=Math.max(1,Math.min(20,parseInt(x.qty)||1));if(!p||p.stock<qty)throw Error(`Product unavailable or insufficient stock: ${p?.name||'item'}`);total+=Number(p.price)*qty;return{id:Number(p.id),name:p.name,price:Number(p.price),qty};});return{normalized,total:money(total)};}
app.post('/api/orders',auth,async(req,res)=>{const client=await pool.connect();try{if(req.user.role!=='customer')return res.status(403).json({error:'Customer account required.'});const {customer_name,phone,email='',address,items,payment_method}=req.body||{};if(!customer_name||!/^[+]?\d[\d\s-]{8,14}$/.test(phone||'')||!address)return res.status(400).json({error:'Enter your name, valid phone number and full address.'});if(!['COD','UPI'].includes(payment_method))return res.status(400).json({error:'Choose COD or UPI payment.'});if(!Array.isArray(items)||!items.length)throw Error('Your cart is empty.');await client.query('BEGIN');const normalized=[];let total=0;for(const item of items){const id=Number(item.id),qty=Math.max(1,Math.min(20,parseInt(item.qty)||1));const got=await client.query('SELECT id,name,price,stock FROM products WHERE id=$1 AND active=TRUE FOR UPDATE',[id]);const product=got.rows[0];if(!product||Number(product.stock)<qty)throw Error(`Product unavailable or insufficient stock: ${product?.name||'item'}`);await client.query('UPDATE products SET stock=stock-$1 WHERE id=$2',[qty,id]);normalized.push({id:Number(product.id),name:product.name,price:Number(product.price),qty,size:String(item.size||''),color:String(item.color||'')});total+=Number(product.price)*qty;}total=money(total);const {rows}=await client.query(`INSERT INTO orders(user_id,customer_name,phone,email,address,items,total,payment_method,payment_status,stage_history) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,jsonb_build_array(jsonb_build_object('status','Placed','at',NOW()))) RETURNING id,status,total`,[req.user.id,customer_name,phone,email,address,JSON.stringify(normalized),total,payment_method,payment_method==='COD'?'Pending':'Awaiting Verification']);await client.query('COMMIT');res.status(201).json({order:rows[0]});}catch(e){await client.query('ROLLBACK').catch(()=>{});res.status(400).json({error:e.message||'Could not place order.'});}finally{client.release();}});
app.post('/api/orders/:id/upi-utr',auth,async(req,res)=>{try{if(req.user.role!=='customer')return res.status(403).json({error:'Customer account required.'});const utr=String(req.body?.utr||'').trim();if(!/^[A-Za-z0-9-]{6,30}$/.test(utr))return res.status(400).json({error:'Enter a valid UTR / Transaction ID (6–30 characters).'});const {rows}=await pool.query("UPDATE orders SET upi_utr=$1,payment_status='Awaiting Verification' WHERE id=$2 AND user_id=$3 AND payment_method='UPI' AND payment_status<>'Paid' RETURNING id,payment_status",[utr,req.params.id,req.user.id]);if(!rows[0])return res.status(404).json({error:'UPI order not found or already paid.'});res.json({success:true,order:rows[0],message:'UTR submitted. Payment is awaiting admin verification.'});}catch(e){res.status(500).json({error:'Could not submit UTR.'});}});
app.patch('/api/admin/orders/:id/payment',adminAuth,async(req,res)=>{const action=String(req.body?.action||'');if(!['approve','reject'].includes(action))return res.status(400).json({error:'Choose approve or reject.'});const {rows}=await pool.query(action==='approve'?"UPDATE orders SET payment_status='Paid',payment_verified_at=NOW() WHERE id=$1 AND payment_method='UPI' AND upi_utr<>'' AND payment_status<>'Paid' RETURNING id,payment_status,payment_verified_at":"UPDATE orders SET payment_status='Rejected',payment_verified_at=NULL WHERE id=$1 AND payment_method='UPI' AND upi_utr<>'' AND payment_status<>'Paid' RETURNING id,payment_status",[req.params.id]);if(!rows[0])return res.status(400).json({error:'No submitted UPI transaction is waiting for verification.'});res.json({success:true,order:rows[0]});});
app.get('/api/my/orders',auth,async(req,res)=>{if(req.user.role!=='customer')return res.status(403).json({error:'Customer account required.'});const {rows}=await pool.query('SELECT id,status,payment_status,payment_method,total,items,created_at,stage_history,delivery_proof FROM orders WHERE user_id=$1 ORDER BY created_at DESC',[req.user.id]);res.json(rows);});
app.get('/api/orders/:id',auth,async(req,res)=>{const q=req.user.role==='admin'?pool.query('SELECT id,status,payment_status,payment_method,total,items,created_at,stage_history,delivery_proof,customer_name,phone,address FROM orders WHERE id=$1',[req.params.id]):pool.query('SELECT id,status,payment_status,payment_method,total,items,created_at,stage_history,delivery_proof,customer_name,phone,address FROM orders WHERE id=$1 AND user_id=$2',[req.params.id,req.user.id]);const {rows}=await q;if(!rows[0])return res.status(404).json({error:'Order not found.'});res.json(rows[0]);});
app.get('/api/admin/orders',adminAuth,async(_req,res)=>{const {rows}=await pool.query('SELECT * FROM orders ORDER BY created_at DESC');res.json(rows);});
app.delete('/api/admin/orders/:id',adminAuth,async(req,res)=>{try{const {rows}=await pool.query('DELETE FROM orders WHERE id=$1 RETURNING id',[req.params.id]);if(!rows[0])return res.status(404).json({error:'Order not found.'});res.json({success:true,deletedOrderId:rows[0].id});}catch(e){console.error('Order delete failed:',e);res.status(500).json({error:'Could not delete this order.'});}});
app.patch('/api/admin/orders/:id/status',adminAuth,async(req,res)=>{try{const allowed=['Confirmed','Ready for Pickup','Picked Up','Packing','Shipped','Out for Delivery','Cancelled','Return Requested','Returned'];const status=String(req.body?.status||'');if(!allowed.includes(status))return res.status(400).json({error:'Invalid order status. Delivered requires a delivery photo.'});const {rows}=await pool.query(`UPDATE orders SET status=$1::text,stage_history=COALESCE(stage_history,'[]'::jsonb)||jsonb_build_array(jsonb_build_object('status',$1::text,'at',NOW())) WHERE id=$2 AND status NOT IN ('Delivered','Cancelled','Picked Up','Returned') RETURNING *`,[status,req.params.id]);if(!rows[0])return res.status(400).json({error:'Order not found or already closed.'});return res.json({success:true,order:rows[0]});}catch(e){console.error('Admin order status update failed:',e);return res.status(500).json({error:'Could not update order status. Check Render Logs for the database error.'});}});
app.post('/api/admin/orders/:id/deliver',adminAuth,upload.single('proof'),async(req,res)=>{try{if(!req.file)return res.status(400).json({error:'Upload delivery proof photo before marking delivered.'});const image=await storeImage(req.file);const {rows}=await pool.query(`UPDATE orders SET status='Delivered',delivery_proof=$1,stage_history=stage_history||jsonb_build_array(jsonb_build_object('status','Delivered','at',NOW())) WHERE id=$2 AND status NOT IN ('Delivered','Cancelled') RETURNING *`,[image,req.params.id]);if(!rows[0])return res.status(400).json({error:'Order not found or already closed.'});res.json(rows[0]);}catch(e){res.status(500).json({error:e.message||'Could not save delivery proof.'});}});
app.post('/api/orders/:id/cancel',auth,async(req,res)=>{if(req.user.role!=='customer')return res.status(403).json({error:'Customer account required.'});const client=await pool.connect();try{await client.query('BEGIN');const found=await client.query("SELECT id,items FROM orders WHERE id=$1 AND user_id=$2 AND status IN ('Placed','Confirmed','Packing') FOR UPDATE",[req.params.id,req.user.id]);if(!found.rows[0]){await client.query('ROLLBACK');return res.status(400).json({error:'This order can no longer be cancelled. Contact support if needed.'});}for(const item of found.rows[0].items||[])await client.query('UPDATE products SET stock=stock+$1 WHERE id=$2',[Math.max(1,parseInt(item.qty)||1),item.id]);await client.query("UPDATE orders SET status='Cancelled',stage_history=stage_history||jsonb_build_array(jsonb_build_object('status','Cancelled','at',NOW())) WHERE id=$1",[req.params.id]);await client.query('COMMIT');res.json({success:true});}catch(e){await client.query('ROLLBACK').catch(()=>{});res.status(500).json({error:'Could not cancel order.'});}finally{client.release();}});
app.delete('/api/my/orders/:id',auth,async(req,res)=>{if(req.user.role!=='customer')return res.status(403).json({error:'Customer account required.'});const {rows}=await pool.query("DELETE FROM orders WHERE id=$1 AND user_id=$2 AND status='Cancelled' RETURNING id",[req.params.id,req.user.id]);if(!rows[0])return res.status(400).json({error:'Only your cancelled orders can be deleted.'});res.json({success:true,deletedOrderId:rows[0].id});});
app.post('/api/contact', async (req,res)=>{try{const name=String(req.body?.name||'').trim(),email=String(req.body?.email||'').trim().toLowerCase(),message=String(req.body?.message||'').trim();if(!name||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||message.length<3||message.length>5000)return res.status(400).json({error:'Enter your name, valid email and message (max 5000 characters).'});const {rows}=await pool.query('INSERT INTO contact_messages(name,email,message) VALUES($1,$2,$3) RETURNING id',[name,email,message]);res.status(201).json({success:true,id:rows[0].id,message:'Message sent to FASHION HUB.'});}catch(e){console.error('Contact message error:',e.message);res.status(500).json({error:'Could not save your message. Please try again.'});}});
app.get('/api/admin/messages',adminAuth,async(_req,res)=>{const {rows}=await pool.query('SELECT * FROM contact_messages ORDER BY created_at DESC');res.json(rows);});
app.patch('/api/admin/messages/:id',adminAuth,async(req,res)=>{const status=String(req.body?.status||'');if(!['New','Read','Replied'].includes(status))return res.status(400).json({error:'Invalid message status.'});const {rows}=await pool.query('UPDATE contact_messages SET status=$1 WHERE id=$2 RETURNING *',[status,req.params.id]);if(!rows[0])return res.status(404).json({error:'Message not found.'});res.json(rows[0]);});
app.delete('/api/admin/messages/:id',adminAuth,async(req,res)=>{const r=await pool.query('DELETE FROM contact_messages WHERE id=$1',[req.params.id]);if(!r.rowCount)return res.status(404).json({error:'Message not found.'});res.json({success:true});});
app.get('/api/health',(_req,res)=>res.json({ok:true,service:'FASHION HUB API',gmailConfigured}));
app.get('/api/config',(_req,res)=>res.json({whatsapp:process.env.ADMIN_WHATSAPP||'917870913905',contactEmail:process.env.CONTACT_EMAIL||'mohammadmustak332487@gmail.com'}));
app.get('*',(_req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.use((err,_req,res,_next)=>res.status(400).json({error:err.message||'Request failed.'}));
app.listen(PORT,()=>console.log(`FASHION HUB running on port ${PORT}`));
