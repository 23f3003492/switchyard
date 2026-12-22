# Security

## Report a vulnerability

Please don't open a public issue. Use **Security → Report a vulnerability** on this repository's GitHub page. Only the latest version receives fixes.

## How your data is protected

- Each deployment serves one person and has its own database.
- The Telegram login is encrypted with AES-256-GCM. The key comes from `APP_SECRET`, which is not in the database.
- Rules, chat names, logs with short message previews and forwarding history are stored **unencrypted** in your database.
- The app is locked with `APP_PASSWORD`. Eight wrong attempts from one address block it for ten minutes.
- The automatic-check address contains a token that can only start a check. It can't read or change anything.
- **Erase everything** in Settings ends the Telegram login and deletes all of the app's data.

## What you should do

- Use a strong, unique `APP_PASSWORD`. Anyone who has it can forward messages as you.
- Don't share your environment variables, database credentials or automatic-check address.
- If you suspect a leak, end the **Switchyard** session in Telegram → Settings → Devices, then change both settings and redeploy.
