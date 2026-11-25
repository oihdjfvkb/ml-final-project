import json
import secrets
import sqlite3
import time
from contextlib import closing


class OAuthSessions:
    """Host-local storage shared by the site's processes and restarts."""

    def __init__(self, path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        with closing(sqlite3.connect(path)) as db, db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS settings (
                    name TEXT PRIMARY KEY, value TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS attempts (
                    state TEXT PRIMARY KEY, browser_id TEXT NOT NULL,
                    expires_at REAL NOT NULL, payload TEXT NOT NULL
                );
            """)

    def signing_key(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("INSERT OR IGNORE INTO settings VALUES (?, ?)",
                       ("signing_key", secrets.token_hex(32)))
            return db.execute("SELECT value FROM settings WHERE name = 'signing_key'").fetchone()[0]

    def save(self, state, browser_id, *, redirect_uri, code_verifier, verified_user):
        now = time.time()
        payload = json.dumps({
            "redirect_uri": redirect_uri,
            "code_verifier": code_verifier,
            "verified_user": verified_user,
        })
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("DELETE FROM attempts WHERE expires_at <= ?", (now,))
            db.execute("INSERT INTO attempts VALUES (?, ?, ?, ?)",
                       (state, browser_id, now + 600, payload))

    def consume(self, state, browser_id, redirect_uri):
        if not state or not browser_id:
            return None
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute(
                "SELECT payload FROM attempts WHERE state = ? AND browser_id = ? AND expires_at > ?",
                (state, browser_id, time.time()),
            ).fetchone()
            if row:
                attempt = json.loads(row[0])
                if attempt["redirect_uri"] == redirect_uri:
                    db.execute("DELETE FROM attempts WHERE state = ?", (state,))
                    return attempt
        return None

    def discard_browser(self, browser_id):
        if browser_id:
            with closing(sqlite3.connect(self.path)) as db, db:
                db.execute("DELETE FROM attempts WHERE browser_id = ?", (browser_id,))
