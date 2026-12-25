# FASHION HUB — Luxury Edition

Black + white + gold storefront with customer signup/login, separate admin login, customer home, cart, wishlist, customer-only My Orders, About Us, Contact Us, logout, product management and order status management.

## Deploy on Render
- New GitHub repository: `fashion-hub-luxury`
- Upload all files and folders in this project (not the parent folder).
- Render Web Service: Build Command `npm install`; Start Command `npm start`.
- Create a Render PostgreSQL database and set `DATABASE_URL` to its Internal Database URL.

## Customer Forgot Password Email Setup
Customer login includes Forgot Password. Admin login does not. To send reset links, configure these Render environment variables:
- `APP_BASE_URL` — deployed website URL, e.g. `https://your-service.onrender.com` (no trailing slash)
- `SMTP_HOST` — email provider SMTP host
- `SMTP_PORT` — usually `587`
- `SMTP_SECURE` — `false` for port 587, `true` for port 465
- `SMTP_USER` — SMTP username
- `SMTP_PASS` — SMTP/app password (keep private)
- `SMTP_FROM` — optional verified sender address
Reset links expire after 30 minutes and can only be used once. Password reset tokens are stored as SHA-256 hashes.

## Required Environment Variables
- `DATABASE_URL` — PostgreSQL Internal Database URL
- `JWT_SECRET` — long random secret, keep private
- `ADMIN_PASSWORD` — strong admin password
- `ADMIN_EMAIL` — admin login email (optional; defaults to admin@fashionhub.in)
- `PG_SSL` — set `true` if required by your database connection
- `ADMIN_WHATSAPP` — optional, digits only

For online payments also configure `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`. Without these, use Cash on Delivery.

## Important
The current image upload uses the server's local `uploads/` folder. On Render, local files can be lost on redeploy/restart unless a Persistent Disk is configured and mounted at the correct path. For production, use Cloudinary or another object-storage service. The Contact Us form opens the customer's email app; it does not send mail automatically. WhatsApp order notifications open a prefilled WhatsApp message from the admin dashboard; automatic notifications require WhatsApp Business API integration.

Customer accounts are stored in PostgreSQL with scrypt password hashes. Customer order APIs return only the signed-in customer's orders. Admin routes require an admin-role token.
