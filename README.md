# FASHION HUB

A mobile-friendly starter e-commerce site with a customer storefront, cart, checkout, order lookup, admin product management, order status updates, WhatsApp message shortcut, COD and optional Razorpay checkout.

## Run locally
1. Install Node.js 20+ and PostgreSQL.
2. Create a PostgreSQL database.
3. Copy `.env.example` to `.env` and fill in `DATABASE_URL`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` and `ADMIN_WHATSAPP`.
4. Run `npm install` then `npm start`.
5. Open `http://localhost:10000`.
6. Open Admin from the top bar, sign in using `ADMIN_EMAIL` and `ADMIN_PASSWORD`, then add products.

## Deploy on Render
1. Push this folder to a GitHub repository.
2. Create a Render **Web Service** from that repository.
3. Build command: `npm install`; Start command: `npm start`.
4. Attach a managed PostgreSQL database and set `DATABASE_URL` to its connection string.
5. Add environment variables from `.env.example`. Set `PG_SSL=true` if your database provider requires SSL.
6. Set a long random `JWT_SECRET`, a strong `ADMIN_PASSWORD`, and `ADMIN_WHATSAPP` in international digits (India example format: 91 followed by the 10-digit number, without + or spaces).

## Online payments
COD works without payment credentials. To enable online checkout, create a Razorpay merchant account, complete its required verification, and add the Razorpay **test** key ID and secret to `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`. Test orders before switching to live credentials. Never put the secret key in frontend code.

## Important production notes
- The WhatsApp button opens a prefilled WhatsApp message for the shop owner. It does not send messages automatically. The owner must set `ADMIN_WHATSAPP` and tap the button. Fully automatic WhatsApp alerts require WhatsApp Business Platform/API credentials and approved templates.
- Uploaded photos are stored in the local `uploads/` folder. Render's normal filesystem is ephemeral, so production image uploads need a persistent disk or cloud image storage (for example Cloudinary/S3) before relying on uploads long-term.
- This is a starter storefront, not yet a complete Flipkart-scale platform. Before accepting real orders, add customer accounts, email/SMS notifications, shipping-carrier integration, refunds/returns workflow, tax invoices, privacy/terms pages, backups, monitoring, and stronger payment-webhook reconciliation.
- Order tracking currently uses the order number. Do not expose order numbers publicly; add customer login or phone OTP verification before a public launch.
- Configure HTTPS and review applicable Indian consumer, tax, privacy and payment requirements before launch.
