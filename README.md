# FASHION HUB

## Gmail API setup for Customer Forgot Password (Render Free compatible)

This project sends customer password-reset messages through the Gmail API over HTTPS (443), instead of SMTP ports 465/587. Admin password reset is not provided.

### Render Environment variables

Keep your existing `DATABASE_URL`, `JWT_SECRET`, and `ADMIN_PASSWORD`. Also set:

- `APP_BASE_URL` = the full deployed website URL, e.g. `https://your-service.onrender.com`
- `GMAIL_CLIENT_ID` = Google OAuth 2.0 Web application client ID
- `GMAIL_CLIENT_SECRET` = its client secret
- `GMAIL_REFRESH_TOKEN` = OAuth refresh token authorized for the Gmail account below
- `GMAIL_SENDER` = the same Gmail address that authorized the OAuth grant

Do not set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, or `SMTP_FROM` for this Gmail API implementation. Never commit OAuth secrets or share them in chat.

### One-time Google setup

1. In Google Cloud Console, create/select a project and enable **Gmail API**.
2. Configure the OAuth consent screen / Google Auth Platform.
3. Create an OAuth Client ID of type **Web application**. Add an authorized redirect URI for the OAuth authorization flow you use to obtain the refresh token.
4. Authorize the Gmail account with the `https://www.googleapis.com/auth/gmail.send` scope and offline access, then securely store the refresh token in Render as `GMAIL_REFRESH_TOKEN`.
5. Set the four `GMAIL_*` variables and `APP_BASE_URL` in Render, then redeploy.

Google's OAuth server issues short-lived access tokens; the backend exchanges the stored refresh token for a fresh access token when sending each reset email.

### Health check

Open `/api/health` on the deployed site. It returns JSON and indicates whether the Gmail API environment variables are present. It does not send a test email.

### Existing project setup

Build command: `npm install`
Start command: `npm start`
Node.js: 20 or newer

## Order tracking and persistent images
- Customer My Orders shows a timestamped timeline for Placed, Confirmed, Packing, Shipped, Out for Delivery and Delivered.
- Admin must upload a JPG/PNG/WEBP delivery proof photo to set an order to Delivered.
- Customers can cancel orders while status is Placed, Confirmed or Packing. Cancellation is disabled after shipping.
- For persistent product and delivery images on Render, configure these environment variables:
  - `CLOUDINARY_CLOUD_NAME`
  - `CLOUDINARY_API_KEY`
  - `CLOUDINARY_API_SECRET`
- Without Cloudinary, uploads use the app's local `uploads` directory, which may be cleared by Render during redeploy/restart. Configure Cloudinary before relying on uploaded images in production. Existing broken local product images may need to be uploaded again.

## Latest maintenance update
- Added a database-backed Contact Us form. Customer messages are stored in PostgreSQL and visible in Admin Dashboard, where they can be marked New/Read/Replied or deleted.
- Added the founder/student introduction to the About Us section.
- Kept order timeline, customer cancellation before shipping, and delivery-proof requirement (admin must upload an image before marking Delivered).
- Added the missing `razorpay` runtime dependency so the server import does not fail on deployment.

## Persistent product and delivery images
Set these Render environment variables to use Cloudinary (recommended for Render):
- `CLOUDINARY_CLOUD_NAME`
- `CLOUDINARY_API_KEY`
- `CLOUDINARY_API_SECRET`

Without all three, uploads fall back to the server's local `uploads` folder, which is not guaranteed to persist across Render redeploys/restarts. Existing broken product image files may need to be uploaded again from Admin.

## Important deployment checks
- Build command: `npm install`
- Start command: `npm start`
- Required existing variables: `DATABASE_URL`, `JWT_SECRET`, `ADMIN_PASSWORD`
- Gmail reset email variables: `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `GMAIL_SENDER`
- `APP_BASE_URL` should be your deployed Render URL for password reset links.
- Online payment requires valid `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`; otherwise use Cash on Delivery.
