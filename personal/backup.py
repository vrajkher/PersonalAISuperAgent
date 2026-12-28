"""Take a consistent encrypted SQLite snapshot or restore to a new path."""
import argparse
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile

os.umask(0o077)
parser = argparse.ArgumentParser()
parser.add_argument("mode", choices=["backup", "restore"])
parser.add_argument("database", type=Path)
parser.add_argument("archive", type=Path)
args = parser.parse_args()
db, archive = args.database.resolve(), args.archive.resolve()
backup = args.mode == "backup"
target = archive if backup else db
if target.exists():
    raise SystemExit("Refusing to overwrite existing output")
target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
with tempfile.TemporaryDirectory(dir=target.parent) as folder:
    snapshot = Path(folder) / "snapshot"
    output = Path(folder) / "archive" if backup else snapshot
    if backup:
        with sqlite3.connect(db.as_uri()+"?mode=ro", uri=True) as src, sqlite3.connect(snapshot) as dst:
            src.backup(dst)
    command = ["gpg", "--no-symkey-cache", "--output", str(output)]
    if os.getenv("RAJ_BACKUP_KEY_FILE"):
        command += ["--batch", "--pinentry-mode", "loopback", "--passphrase-file", os.environ["RAJ_BACKUP_KEY_FILE"]]
    command += ["--symmetric", "--cipher-algo", "AES256", str(snapshot)] if backup else ["--decrypt", str(archive)]
    subprocess.run(command, check=True)
    if not backup:
        with sqlite3.connect(snapshot) as conn:
            if conn.execute("PRAGMA integrity_check").fetchone() != ("ok",):
                raise SystemExit("Invalid database")
            conn.execute("SELECT id FROM personal_task LIMIT 1")
            tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            # A restored archive must never replay pending external effects.
            if "personal_approval" in tables:
                conn.execute("UPDATE personal_approval SET status='expired' WHERE status IN ('pending','approved')")
                conn.execute("UPDATE personal_approval SET status='unknown' WHERE status='sending'")
                conn.execute("UPDATE personal_task SET delivery='unknown' WHERE delivery IN ('pending','sending')")
                conn.execute("UPDATE personal_schedule SET enabled=0")
                conn.execute("DELETE FROM personal_kv WHERE id='backup.drive'")
                conn.execute("INSERT INTO personal_config(data,at) SELECT json_set(coalesce((SELECT data FROM personal_config ORDER BY id DESC LIMIT 1),'{}'),'$.paused',json('true')),datetime('now')")
            if "plugin_grant" in tables:
                conn.execute("DELETE FROM plugin_grant")
            if "tool_operation" in tables:
                conn.execute("UPDATE tool_operation SET status='cancelled', output='Restored' WHERE status IN ('ready','requested','awaiting_approval')")
                conn.execute("UPDATE tool_operation SET status='unknown' WHERE status='executing'")
            if "notification" in tables:
                conn.execute("UPDATE notification SET status='unknown' WHERE status IN ('pending','sending')")
            conn.commit()
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    os.link(output, target)
