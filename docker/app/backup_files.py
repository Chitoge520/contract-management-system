#!/usr/bin/env python3
"""File store of the incremental backup (used by backup.sh, restore-check.sh and deploy.sh; Python 3.8, no packages).

Uploaded files never change once saved, so every content is kept once in <store>/objects/<xx>/<sha256>. Each backup
archive holds files.json, the list of the files that belong to it: [{"path", "size", "sha256"}, ...].

  store   DATA/files STORE files.json     copy what is new, write the list
  prune   STORE BACKUP_DIR                delete contents that no remaining backup lists
  restore BACKUP.tar.gz STORE TARGET      rebuild the data folder TARGET (must not exist); every file is verified
          [--link]                        hard links instead of copies (restore drill)
          [--reuse OLD_DATA]              take unchanged files from this data folder (rollback)
Older, complete archives (no files.json) are restored as they are.
"""
import argparse
import hashlib
import json
import os
import shutil
import sys
import tarfile
import tempfile
import time

CHUNK = 1024 * 1024
MIN_FREE = 2 * 1024 ** 3


def object_path(store, sha):
    return os.path.join(store, "objects", sha[:2], sha)


def digest(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(CHUNK), b""):
            h.update(b)
    return h.hexdigest()


def write_json(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def store(src, pool, out):
    os.makedirs(os.path.join(pool, "objects"), mode=0o700, exist_ok=True)
    index_file = os.path.join(pool, "index.json")   # only saves reading unchanged files again; may be deleted
    try:
        with open(index_file, encoding="utf-8") as f:
            index = json.load(f)
    except (OSError, ValueError):
        index = {}
    seen, listing, new, new_bytes = {}, [], 0, 0
    for folder, dirs, names in os.walk(src):
        dirs.sort()
        for name in sorted(names):
            path = os.path.join(folder, name)
            rel = os.path.relpath(path, src).replace(os.sep, "/")
            try:
                st = os.stat(path)
                known = index.get(rel)
                if known and known[:2] == [st.st_size, st.st_mtime_ns] \
                        and os.path.isfile(object_path(pool, known[2])) \
                        and os.path.getsize(object_path(pool, known[2])) == st.st_size:
                    sha = known[2]
                else:
                    if shutil.disk_usage(pool).free < st.st_size + MIN_FREE:
                        sys.exit("not enough disk space for the backup")
                    fd, tmp = tempfile.mkstemp(dir=pool, prefix=".new_")
                    try:
                        h = hashlib.sha256()
                        with os.fdopen(fd, "wb") as dst, open(path, "rb") as f:
                            for b in iter(lambda: f.read(CHUNK), b""):
                                h.update(b)
                                dst.write(b)
                            dst.flush()
                            os.fsync(dst.fileno())
                        sha = h.hexdigest()
                        target = object_path(pool, sha)
                        os.makedirs(os.path.dirname(target), mode=0o700, exist_ok=True)
                        if not os.path.isfile(target) or os.path.getsize(target) != os.path.getsize(tmp):
                            new += 1
                            new_bytes += os.path.getsize(tmp)
                            os.replace(tmp, target)
                    finally:
                        if os.path.exists(tmp):
                            os.unlink(tmp)
            except FileNotFoundError:
                continue   # deleted in the program while the backup runs
            size = os.path.getsize(object_path(pool, sha))
            seen[rel] = [st.st_size, st.st_mtime_ns, sha]
            listing.append({"path": rel, "size": size, "sha256": sha})
    write_json(index_file, seen)
    write_json(out, listing)
    print("files %d, new %d (%.1f MB)" % (len(listing), new, new_bytes / 1048576.0))


def read_listing(archive):
    """The archive's file list, or None for an older complete archive. files.json is the first member."""
    with tarfile.open(archive, "r:gz") as t:
        for m in t:
            if m.name == "files.json":
                return json.loads(t.extractfile(m).read().decode("utf-8"))
    return None


def prune(pool, backups):
    needed = set()
    for name in os.listdir(backups):
        if name.endswith(".tar.gz"):
            try:
                needed.update(f["sha256"] for f in read_listing(os.path.join(backups, name)) or [])
            except Exception as e:  # noqa: BLE001 - never delete on incomplete knowledge
                sys.exit("cannot read %s (%s); nothing was cleaned up" % (name, e))
    removed = 0
    for folder, _, names in os.walk(os.path.join(pool, "objects")):
        for name in names:
            path = os.path.join(folder, name)
            if name not in needed and time.time() - os.path.getmtime(path) > 86400:
                os.unlink(path)
                removed += 1
    for name in os.listdir(pool):   # left behind by an interrupted run
        if name.startswith(".new_") and time.time() - os.path.getmtime(os.path.join(pool, name)) > 86400:
            os.unlink(os.path.join(pool, name))
    print("cleaned up %d" % removed)


def restore(archive, pool, target, link, reuse):
    if os.path.exists(target):
        sys.exit("%s already exists" % target)
    parent = os.path.dirname(os.path.abspath(target))
    work = tempfile.mkdtemp(dir=parent, prefix=".restore_")
    try:
        with tarfile.open(archive, "r:gz") as t:
            for m in t:
                if m.name == "data" or m.name.startswith("data/"):
                    if ".." in m.name.split("/") or not (m.isfile() or m.isdir()):
                        sys.exit("unexpected entry %s" % m.name)
                    t.extract(m, work)
        data = os.path.join(work, "data")
        listing = read_listing(archive)
        for f in listing or []:
            rel = f["path"]
            if rel.startswith("/") or ".." in rel.split("/"):
                sys.exit("unexpected path %s" % rel)
            dst = os.path.join(data, "files", rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            old = os.path.join(reuse, "files", rel) if reuse else None
            obj = object_path(pool, f["sha256"])
            if old and os.path.isfile(old) and digest(old) == f["sha256"]:
                source, as_link = old, True
            else:
                source, as_link = obj, link
            if not os.path.isfile(source):
                sys.exit("missing in the file store: %s (%s)" % (rel, f["sha256"]))
            if as_link:
                try:
                    os.link(source, dst)
                except OSError:
                    shutil.copyfile(source, dst)
            else:
                shutil.copyfile(source, dst)
            if source is not old and digest(dst) != f["sha256"]:
                sys.exit("damaged in the file store: %s" % rel)
        os.makedirs(os.path.join(data, "files"), exist_ok=True)
        os.chmod(data, 0o700)
        os.rename(data, target)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    print("restored %s" % ("%d files verified" % len(listing) if listing is not None else "from a complete archive"))


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd")
    a = sub.add_parser("store"); a.add_argument("src"); a.add_argument("pool"); a.add_argument("out")
    a = sub.add_parser("prune"); a.add_argument("pool"); a.add_argument("backups")
    a = sub.add_parser("restore"); a.add_argument("archive"); a.add_argument("pool"); a.add_argument("target")
    a.add_argument("--link", action="store_true"); a.add_argument("--reuse")
    o = p.parse_args()
    os.umask(0o077)
    if o.cmd == "store":
        store(o.src, o.pool, o.out)
    elif o.cmd == "prune":
        prune(o.pool, o.backups)
    elif o.cmd == "restore":
        restore(o.archive, o.pool, o.target, o.link, o.reuse)
    else:
        p.error("store, prune or restore")


if __name__ == "__main__":
    main()
