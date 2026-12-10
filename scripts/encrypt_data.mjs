#!/usr/bin/env node
// Bundles data/*.json, gzips it, and encrypts it with AES-256-GCM using a key derived from the
// dashboard password (PBKDF2-SHA256). Only data/bundle.enc is committed, so the public repo and
// GitHub Pages never serve readable lead data. The browser decrypts it after the password is entered.
//
//   DASHBOARD_PASSWORD=... node scripts/encrypt_data.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { randomBytes, pbkdf2Sync, createCipheriv } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const password = process.env.DASHBOARD_PASSWORD;
if (!password) { console.error("Set DASHBOARD_PASSWORD"); process.exit(1); }

const ITER = 250000;
const bundle = {};
for (const name of ["business", "meta", "leads", "storms", "warnings", "permits"]) {
  bundle[name] = JSON.parse(readFileSync(join(root, "data", `${name}.json`), "utf8"));
}
// Optional browser key for the live business-phone lookup (Google Places API, New). It travels
// inside the encrypted bundle so it never sits in the public repo; restrict it to the site's
// referrer and to the Places API in Google Cloud.
bundle.config = { places_key: process.env.GOOGLE_PLACES_KEY || null };
const plain = gzipSync(Buffer.from(JSON.stringify(bundle)), { level: 9 });
const salt = randomBytes(16), iv = randomBytes(12);
const key = pbkdf2Sync(password, salt, ITER, 32, "sha256");
const c = createCipheriv("aes-256-gcm", key, iv);
const ct = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]); // WebCrypto expects tag appended
writeFileSync(join(root, "data", "bundle.enc"), JSON.stringify({
  v: 1, kdf: "PBKDF2-SHA256", iter: ITER, salt: salt.toString("base64"), iv: iv.toString("base64"),
  generated_at: bundle.meta.generated_at, data: ct.toString("base64"),
}));
console.log(`encrypted bundle: ${(plain.length / 1e6).toFixed(2)} MB gzipped -> data/bundle.enc`);
