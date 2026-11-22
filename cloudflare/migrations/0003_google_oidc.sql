-- Solo estructura. users.google_sub debe proceder de una vinculacion autorizada
-- previamente; este flujo no importa, vincula ni crea usuarios.
CREATE TABLE google_oidc_transactions (
  state_hash TEXT PRIMARY KEY,
  browser_hash TEXT NOT NULL,
  verifier TEXT NOT NULL,
  nonce TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX google_oidc_expiry ON google_oidc_transactions(expires_at);
