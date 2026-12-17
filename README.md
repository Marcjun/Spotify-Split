# Spotify Split

Minimalist iOS-friendly PWA and Google Apps Script backend to track a shared Spotify Family plan (5-way split by default: you + 4 friends), automatically import monthly Mercado Pago Spotify debits from Gmail, and generate ready-to-paste Spanish WhatsApp messages.

## Features

- **Automatic Gmail Detection (Mercado Pago):** Hourly Google Apps Script trigger scans Gmail for approved Mercado Pago Spotify debit emails and creates the new billing month automatically.
- **No Advance Payments:** Payments are strictly capped at each friend's current unpaid balance.
- **Two Ways to Record Payments:**
  - **By Month:** Check off one or more unpaid months (`Juan pagó marzo, abril y mayo`).
  - **By Amount ($):** Enter an exact peso amount applied FIFO across oldest unpaid months, supporting partial payments (`Juan abonó $500 de abril (debe $1700)`).
- **1-Tap WhatsApp Messages:**
  - Monthly accreditation summary:
    ```text
    Acreditó septiembre - 11000$. Deben:
    xx - 1700
    yy - 2500
    zz - 10000
    ```
  - Per-payment confirmation copied automatically on save.
- **Works Offline / Local Mode:** Usable immediately with `localStorage` before connecting Google Sheets & Gmail.

## Project Structure

```text
SpotifySplit/
├── index.html            # iOS PWA entry point
├── styles.css            # Mobile-first dark UI with iOS safe-area support
├── core.js               # Accounting, FIFO allocation, email parser, WhatsApp formatting
├── app.js                # PWA controller (Local Mode + Google Apps Script API sync)
├── manifest.json         # PWA manifest
├── sw.js                 # Service worker for offline shell caching
├── apple-touch-icon.png  # 180x180 iOS Home Screen icon
├── icon-192.png          # 192x192 PWA icon
├── icon-512.png          # 512x512 PWA icon
├── icon.svg              # Vector icon source
├── backend/
│   └── Code.gs           # Google Apps Script (Google Sheets DB + Gmail parser + JSON API)
└── tests/
    ├── core.test.js      # Node.js unit tests for core.js
    └── test.html         # Browser-based unit test runner (zero dependencies)
```

## Setup Guide

### 1. Set Up the Google Sheets + Gmail Backend (Free, 24/7)

1. Create a new blank **Google Sheet** (e.g., `Spotify Split`).
2. Open **Extensions → Apps Script**.
3. Delete any default code in `Code.gs` and paste the entire contents of `backend/Code.gs`. Save (`Ctrl+S`).
4. In the toolbar dropdown, select **`setupSpreadsheet`** and click **Run** (grant Gmail + Sheets permissions when prompted).
5. Open **Execution Log** (or the newly created `Settings` tab in your Sheet) and note your generated **`api_token`**.
6. *(Recommended)* Select **`testGmailParser`** and click **Run** to verify that your real Mercado Pago Spotify emails are detected with the right ARS amount and month. If needed, adjust `gmail_query` in the `Settings` tab.
7. Select **`installTrigger`** and click **Run** to enable hourly automatic Gmail imports.
8. Click **Deploy → New deployment**:
   - **Type:** Web app
   - **Execute as:** Me
   - **Who has access:** Anyone *(requests are still protected by your secret `api_token`)*
9. Copy the resulting **Web App URL** (`https://script.google.com/macros/s/.../exec`).

### 2. Host the iOS PWA (GitHub Pages — Free HTTPS)

iOS Safari requires HTTPS for PWA installation and clipboard access.

1. Create a new GitHub repository (e.g., `spotify-split`) and push the files from `C:\Programas\SpotifySplit\`.
2. In GitHub, go to **Settings → Pages → Build and deployment**:
   - **Source:** Deploy from a branch
   - **Branch:** `main` / `/ (root)`
3. Open your published URL (`https://<username>.github.io/spotify-split/`) in **iPhone Safari**.

### 3. Install on iPhone & Connect

1. In iPhone Safari, tap **Share → Add to Home Screen → Add**.
2. Launch **Spotify Split** from your Home Screen.
3. Go to the **Settings** tab:
   - Paste your **Apps Script Web App URL** and **API Token**, then tap **Connect & Sync**.
   - Rename the 4 default friends under **Group & Split Settings** and tap **Save Settings**.

## Local Testing

Run unit tests directly in any browser by opening `tests\test.html` (or with Node.js if installed: `node tests\core.test.js`).

Preview locally on Windows:

```powershell
python -m http.server 8080
```

Then open `http://127.0.0.1:8080` in your browser.
