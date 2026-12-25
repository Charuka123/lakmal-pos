========================================================================
LAKMAL BOOSHOP POS v4.0 — STANDALONE COMPLETE EDITION (SETUP GUIDE)
100% Independent • Zero Admin Panel Needed • Existing Data 100% Safe
========================================================================

1. GITHUB PAGES UPLOAD (Existing Repo: lakmal-pos)
   Upload all 9 files from this folder to your Lakmal Booshop GitHub repo:
   - index.html          (POS App: Bill Merge + Photo Upload + AI + Web Manager)
   - shop.html           (Customer Online Storefront — Baloon.LK Dark/Light Pro)
   - lakmal-ai.js        (Gemini AI Analyst, Supplier Bill Scanner, Stock Doctor)
   - lakmal-web.js       (My Web Studio + Auto Stock Sync + Live Orders Inbox)
   - lakmal-invoices.js  (A4 Formal Invoices & Quotations)
   - lakmal-reports.js   (Daily Cash Close Z-Report & 10 Audit Reports)
   - sw.js               (Offline PWA Cache v4)
   - manifest.json
   - icon-192.png & icon-512.png

   POS URL   : https://<your-github-username>.github.io/<repo>/
   STORE URL : https://<your-github-username>.github.io/<repo>/shop.html

2. FIREBASE FIRESTORE RULES (Project: lakmalbspos -> Firestore -> Rules)
   Make sure public_stores and public_order_status are allowed in Rules:

   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /workspaces/{wsId}/{document=**} {
         allow read, write: if true;
       }
       match /public_stores/{docId} {
         allow read, write: if true;
       }
       match /public_order_status/{orderNo} {
         allow read, write: if true;
       }
     }
   }

3. ONE-TIME OPTIONAL SETUP INSIDE POS (Synced automatically to all shop phones!)
   A) Item Photo Upload (Cloudinary — Free 25GB):
      POS -> Settings -> "Item Photo Upload (Cloudinary)" ->
      Enter Cloud Name + Unsigned Upload Preset -> Test Upload -> Save!
   B) Gemini AI (Chat + Supplier Bill Photo Scanner):
      POS -> ✨ AI -> "Setup" tab -> Paste free Gemini API Key
      (from https://aistudio.google.com/apikey) -> Save -> Test Connection!
   C) Publish Online Shop:
      POS -> 🌐 Web -> Set Shop Info/WhatsApp/Theme -> Click
      "Save & Publish Online Store Live" -> Share your shop.html link!
========================================================================
