import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("pull_oci", Path(__file__).with_name("pull-oci.py"))
pull_oci = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pull_oci)


class PullOciTest(unittest.TestCase):
    def test_part_path_preserves_range_suffix(self):
        path = pull_oci.chunk_path(Path("/tmp/chunks"), "sha256:abcdef", 16, 31)
        part = pull_oci.part_path(path)
        self.assertEqual(path.name, "abcdef.16-31")
        self.assertEqual(part.name, "abcdef.16-31.part")
        self.assertNotEqual(pull_oci.part_path(pull_oci.chunk_path(Path("/tmp/chunks"), "sha256:abcdef", 32, 47)), part)

    def test_chunk_ranges_cover_exact_byte_span(self):
        self.assertEqual(pull_oci.chunk_ranges(10, 16), [(0, 9)])
        self.assertEqual(pull_oci.chunk_ranges(35, 16), [(0, 15), (16, 31), (32, 34)])
        with self.assertRaises(ValueError):
            pull_oci.chunk_ranges(0, 16)

    def test_resolves_multi_arch_index_and_single_manifest(self):
        index = {
            "manifests": [
                {"digest": "sha256:arm", "platform": {"os": "linux", "architecture": "arm64"}},
                {"digest": "sha256:amd", "platform": {"os": "linux", "architecture": "amd64"}},
            ]
        }
        self.assertEqual(pull_oci.resolve_platform_manifest(index, "linux/amd64"), "sha256:amd")
        self.assertIsNone(pull_oci.resolve_platform_manifest({"config": {}, "layers": []}, "linux/amd64"))
        with self.assertRaises(RuntimeError):
            pull_oci.resolve_platform_manifest(index, "linux/s390x")

    def test_parses_image_refs_and_release_tags(self):
        self.assertEqual(
            pull_oci.parse_image_ref("ghcr.io/shiguang-lab/plasmic-server:0.10.16"),
            ("ghcr.io", "shiguang-lab/plasmic-server", "0.10.16"),
        )
        self.assertEqual(
            pull_oci.release_images("0.10.16"),
            [
                "ghcr.io/shiguang-lab/plasmic-web:0.10.16",
                "ghcr.io/shiguang-lab/plasmic-preview:0.10.16",
                "ghcr.io/shiguang-lab/plasmic-server:0.10.16",
                "ghcr.io/shiguang-lab/plasmic-cover-worker:0.10.16",
            ],
        )
        with self.assertRaises(ValueError):
            pull_oci.release_images("latest")


if __name__ == "__main__":
    unittest.main()
