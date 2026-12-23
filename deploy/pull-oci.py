#!/usr/bin/env python3
"""Resumably pull OCI images over IPv4 HTTP Range chunks and load into Docker."""

import argparse
import concurrent.futures
import fcntl
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import threading
import time

ACCEPT_HEADERS = (
    "application/vnd.oci.image.index.v1+json, "
    "application/vnd.docker.distribution.manifest.list.v2+json, "
    "application/vnd.oci.image.manifest.v1+json, "
    "application/vnd.docker.distribution.manifest.v2+json"
)
DEFAULT_CHUNK_SIZE = 16 * 1024 * 1024


def digest_hex(digest):
    return digest.split(":", 1)[1]


def parse_image_ref(image_ref):
    match = re.fullmatch(r"([^/]+)(?:/([^:@]+)):([^:@]+)", image_ref)
    if not match:
        raise ValueError(f"image reference must be <registry>/<repository>:<tag>: {image_ref}")
    return match.group(1), match.group(2), match.group(3)


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return "sha256:" + digest.hexdigest()


def chunk_ranges(size, chunk_size=DEFAULT_CHUNK_SIZE):
    if size <= 0:
        raise ValueError("blob size must be positive")
    if chunk_size <= 0:
        raise ValueError("chunk size must be positive")
    return [(start, min(start + chunk_size - 1, size - 1)) for start in range(0, size, chunk_size)]


def chunk_path(chunks_dir, digest, start, end):
    return chunks_dir / f"{digest_hex(digest)}.{start}-{end}"


def part_path(out_path):
    # Append ".part" instead of using Path.with_suffix(), which truncates ".<start>-<end>".
    return Path(str(out_path) + ".part")


def resolve_platform_manifest(manifest, platform="linux/amd64"):
    if "manifests" not in manifest:
        return None
    target_os, target_arch = platform.split("/", 1)
    for entry in manifest["manifests"]:
        info = entry.get("platform") or {}
        if info.get("os") == target_os and info.get("architecture") == target_arch:
            return entry["digest"]
    raise RuntimeError(f"no manifest found for platform {platform}")


def release_images(tag):
    if not re.fullmatch(r"\d+\.\d+\.\d+", tag):
        raise ValueError("release tag must be a numeric release (e.g. 0.10.16)")
    return [
        f"ghcr.io/shiguang-lab/plasmic-web:{tag}",
        f"ghcr.io/shiguang-lab/plasmic-preview:{tag}",
        f"ghcr.io/shiguang-lab/plasmic-server:{tag}",
        f"ghcr.io/shiguang-lab/plasmic-cover-worker:{tag}",
    ]


class RegistryClient:
    def __init__(self, registry, repository, ipv4=True):
        self.registry = registry
        self.repository = repository
        self.ipv4 = ipv4
        self._lock = threading.Lock()
        self._token = None
        self._token_at = 0.0
        self._blob_urls = {}

    def _curl_base(self, max_time=30):
        cmd = ["curl"]
        if self.ipv4:
            cmd.append("-4")
        cmd.extend(["-fsSL", "--max-time", str(max_time)])
        return cmd

    def get_token(self, force=False):
        with self._lock:
            if not force and self._token and time.time() - self._token_at < 240:
                return self._token
            if self.registry == "ghcr.io":
                url = f"https://ghcr.io/token?service=ghcr.io&scope=repository:{self.repository}:pull"
            else:
                raise RuntimeError(f"unsupported registry for anonymous pull: {self.registry}")
            output = subprocess.check_output(self._curl_base(20) + ["--retry", "3", url], text=True)
            self._token = json.loads(output)["token"]
            self._token_at = time.time()
            return self._token

    def get_manifest(self, ref, platform="linux/amd64"):
        token = self.get_token()
        url = f"https://{self.registry}/v2/{self.repository}/manifests/{ref}"
        raw = subprocess.check_output(
            self._curl_base(30)
            + ["--retry", "3", "-H", f"Authorization: Bearer {token}", "-H", f"Accept: {ACCEPT_HEADERS}", url],
            text=True,
        )
        manifest = json.loads(raw)
        child_digest = resolve_platform_manifest(manifest, platform)
        if child_digest:
            return self.get_manifest(child_digest, platform)
        return manifest

    def get_blob_url(self, digest, force=False):
        with self._lock:
            entry = self._blob_urls.get(digest)
            if not force and entry and time.time() - entry[1] < 180:
                return entry[0]
        token = self.get_token(force=force)
        api_url = f"https://{self.registry}/v2/{self.repository}/blobs/{digest}"
        cmd = ["curl"]
        if self.ipv4:
            cmd.append("-4")
        cmd.extend([
            "-sS", "-D", "-", "-o", "/dev/null", "--max-time", "20", "--retry", "3",
            "-H", f"Authorization: Bearer {token}", api_url,
        ])
        headers = subprocess.check_output(cmd, text=True)
        resolved = api_url
        for line in headers.splitlines():
            if line.lower().startswith("location:"):
                resolved = line.split(":", 1)[1].strip()
                break
        with self._lock:
            self._blob_urls[digest] = (resolved, time.time())
        return resolved

    def download_range(self, digest, start, end, out_path, attempts=12):
        expected = end - start + 1
        if out_path.exists() and out_path.stat().st_size == expected:
            return expected, True
        tmp = part_path(out_path)
        for attempt in range(attempts):
            try:
                url = self.get_blob_url(digest, force=(attempt > 0))
                cmd = self._curl_base(120) + [
                    "--speed-limit", "15000", "--speed-time", "20",
                    "-r", f"{start}-{end}", "-o", str(tmp),
                ]
                if f"https://{self.registry}/v2/" in url:
                    cmd.extend(["-H", f"Authorization: Bearer {self.get_token()}"])
                cmd.append(url)
                subprocess.check_call(cmd, stderr=subprocess.DEVNULL)
                if tmp.stat().st_size == expected:
                    tmp.replace(out_path)
                    return expected, False
            except Exception as error:
                print(f"  retry {attempt + 1}/{attempts} {digest[:19]} {start}-{end}: {error}", flush=True)
                if attempt + 1 == attempts:
                    raise
                time.sleep(min(5, 1 + attempt))
        raise RuntimeError(f"size mismatch for {out_path}")


def pull_image(image_ref, work_root, platform="linux/amd64", workers=6, chunk_size=DEFAULT_CHUNK_SIZE, dry_run=False):
    registry, repository, tag = parse_image_ref(image_ref)
    safe_name = re.sub(r"[^A-Za-z0-9_.-]+", "_", f"{repository}-{tag}")
    base = work_root / safe_name
    chunks_dir = base / "chunks"
    layers_dir = base / "layers"
    client = RegistryClient(registry, repository)
    manifest = client.get_manifest(tag, platform)
    cfg = manifest["config"]
    layers = manifest["layers"]
    total_mb = sum(layer["size"] for layer in layers) / (1024 * 1024)
    print(f"Image {image_ref} ({platform}): {len(layers)} layers, {total_mb:.1f} MB", flush=True)
    if dry_run:
        return

    base.mkdir(parents=True, exist_ok=True)
    chunks_dir.mkdir(exist_ok=True)
    layers_dir.mkdir(exist_ok=True)
    for stale in chunks_dir.glob("*.part"):
        stale.unlink(missing_ok=True)

    def fetch_blob(digest, size, out_path):
        if out_path.exists() and out_path.stat().st_size == size and sha256_file(out_path) == digest:
            print(f"cached {digest[:19]} ({size / 1024 / 1024:.1f} MB)", flush=True)
            return
        started = time.time()
        ranges = chunk_ranges(size, chunk_size)
        if len(ranges) == 1:
            client.download_range(digest, 0, size - 1, out_path)
        else:
            targets = [(start, end, chunk_path(chunks_dir, digest, start, end)) for start, end in ranges]
            done = 0
            with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as executor:
                futures = [executor.submit(client.download_range, digest, start, end, path) for start, end, path in targets]
                for future in concurrent.futures.as_completed(futures):
                    count, _ = future.result()
                    done += count
                    print(f"  {digest[:19]}: {done / 1024 / 1024:.0f}/{size / 1024 / 1024:.0f} MB ({done * 100 / size:.0f}%)", flush=True)
            assembling = Path(str(out_path) + ".assembling")
            with open(assembling, "wb") as output:
                for _, _, path in targets:
                    with open(path, "rb") as source:
                        shutil.copyfileobj(source, output, 1024 * 1024)
            assembling.replace(out_path)
            for _, _, path in targets:
                path.unlink(missing_ok=True)
        actual = sha256_file(out_path)
        if actual != digest:
            out_path.unlink(missing_ok=True)
            raise RuntimeError(f"SHA mismatch for {digest}: got {actual}")
        elapsed = max(time.time() - started, 0.1)
        print(f"done   {digest[:19]} ({size / 1024 / 1024:.1f} MB in {elapsed:.1f}s = {size / 1024 / 1024 / elapsed:.2f} MB/s)", flush=True)

    cfg_name = digest_hex(cfg["digest"]) + ".json"
    fetch_blob(cfg["digest"], cfg["size"], base / cfg_name)
    for layer in sorted(layers, key=lambda item: item["size"], reverse=True):
        fetch_blob(layer["digest"], layer["size"], layers_dir / (digest_hex(layer["digest"]) + ".tar.gz"))

    docker_manifest = [{
        "Config": cfg_name,
        "RepoTags": [image_ref],
        "Layers": [f"layers/{digest_hex(layer['digest'])}.tar.gz" for layer in layers],
    }]
    (base / "manifest.json").write_text(json.dumps(docker_manifest))
    print(f"Loading {image_ref} into Docker...", flush=True)
    tar_proc = subprocess.Popen(
        ["tar", "-cf", "-", "-C", str(base), "manifest.json", cfg_name, "layers"],
        stdout=subprocess.PIPE,
    )
    try:
        subprocess.check_call(["docker", "load"], stdin=tar_proc.stdout)
    finally:
        tar_proc.stdout.close()
    if tar_proc.wait() != 0:
        raise RuntimeError("tar stream failed during docker load")
    shutil.rmtree(base, ignore_errors=True)
    print(f"Loaded {image_ref}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("images", nargs="*", help="full image references (e.g. ghcr.io/org/app:0.10.16)")
    parser.add_argument("--tag", help="pull plasmic-web, plasmic-preview, plasmic-server, and plasmic-cover-worker for this numeric release tag")
    parser.add_argument("--platform", default="linux/amd64")
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--chunk-mb", type=int, default=16)
    parser.add_argument("--work-dir", type=Path, default=Path(__file__).resolve().parent / ".oci-pull-cache")
    parser.add_argument("--dry-run", action="store_true", help="inspect manifests and sizes without downloading")
    args = parser.parse_args()
    if bool(args.tag) == bool(args.images):
        parser.error("provide either --tag <version> or explicit image references")
    images = release_images(args.tag) if args.tag else args.images
    args.work_dir.mkdir(parents=True, exist_ok=True)
    with (args.work_dir / ".lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        for image_ref in images:
            pull_image(
                image_ref,
                args.work_dir,
                platform=args.platform,
                workers=args.workers,
                chunk_size=args.chunk_mb * 1024 * 1024,
                dry_run=args.dry_run,
            )


if __name__ == "__main__":
    main()
