# Spectrum Credit frontend

The frontend uses React 18 and Vite. Sign-in now uses the Node/Express `/api/auth/login` endpoint; the returned server role is shown in the UI and the role simulator has been removed.

```sh
npm install
npm run dev
```

The development server proxies `/api` to the Node/Express backend at `http://127.0.0.1:3000`. Start the MySQL-backed Express service from `backend/` with `npm start`. Provider callbacks and transaction APIs need the environment configuration described in `backend/.env.example`.

Create a production bundle with `npm run build`. The deployable files are written to `dist/`; Express serves that bundle from `/`. `npm run preview` serves it locally from the frontend folder, but authenticated operations require the API.

Opening `dist/index.html` directly with `file://` runs a browser-local demo and does not require the API or MySQL. The demo credentials are defined in `js/app.js`; data stays in that browser's local storage. For authenticated API access, open the app through the Node/Express server instead.

The existing business and screen logic remains in `js/`. React owns the page shell and screen mount points while the legacy templates are migrated into components.
