"""Automated tests for briefing/weekly Python data pipelines and asset tooling."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from scripts.briefing.fetchers.politics import classify_market_region
from scripts.briefing.schema import DailyBriefing
from scripts.common.bump_assets import compute_updated_html, compute_updated_sw
from scripts.common.entity_store import find_unrated_sources, normalize_edition_entities
from scripts.weekly.schema import WeeklyBriefing

REPO_ROOT = Path(__file__).resolve().parents[1]


class TestEntityStore(unittest.TestCase):
    def test_normalize_edition_entities_decodes_wiki_title_and_flags_missing(self) -> None:
        edition = {
            "news": [
                {
                    "title": "*Alice Example* meets *Unlisted Person* in *Dune*",
                    "summary": "Review of *Dune*.",
                }
            ],
            "entities": [
                {
                    "mention": "Alice Example",
                    "type": "person",
                    "canonical": "Alice Example",
                    "wiki_title": "Alice%20Example",
                },
                {
                    "mention": "Alice Example",
                    "type": "person",
                    "canonical": "Duplicate",
                    "wiki_title": "Duplicate",
                },
                {
                    "mention": "Dune",
                    "type": "work",
                    "canonical": "Dune (novel)",
                    "wiki_title": "Dune_%28novel%29",
                },
            ],
        }
        cleaned, missing = normalize_edition_entities(edition)
        by_mention = {item["mention"]: item for item in cleaned}
        self.assertEqual(len(cleaned), 2)
        self.assertEqual(by_mention["Alice Example"]["wiki_title"], "Alice Example")
        self.assertEqual(by_mention["Dune"]["wiki_title"], "Dune (novel)")
        self.assertEqual(missing, ["Unlisted Person"])

    def test_find_unrated_sources_catches_unknown_and_passes_latest(self) -> None:
        synthetic = {"news": [{"sources": [{"name": "Reuters"}, {"name": "Completely Unknown Press"}]}]}
        self.assertEqual(find_unrated_sources(synthetic), ["Completely Unknown Press"])

        for rel in ("briefing/data/latest.json", "weekly/data/latest.json"):
            data = json.loads((REPO_ROOT / rel).read_text(encoding="utf-8"))
            self.assertEqual(find_unrated_sources(data), [], f"Unrated sources in {rel}")


class TestPredictionMarketClassification(unittest.TestCase):
    def test_classify_market_region(self) -> None:
        self.assertEqual(classify_market_region("Will Trump win the 2028 GOP primary?"), "us")
        self.assertEqual(classify_market_region("Will the Federal Reserve cut rates in June?"), "us")
        self.assertEqual(classify_market_region("Will Germany hold a snap election in 2026?"), "global")
        self.assertEqual(classify_market_region("Will Russia and Ukraine sign a ceasefire?"), "global")


class TestLiveSchemaValidation(unittest.TestCase):
    def test_daily_latest_json_validates(self) -> None:
        raw = json.loads((REPO_ROOT / "briefing/data/latest.json").read_text(encoding="utf-8"))
        parsed = DailyBriefing.model_validate(raw)
        self.assertTrue(parsed.date)
        self.assertGreater(len(parsed.top_news), 0)

    def test_weekly_latest_json_validates(self) -> None:
        raw = json.loads((REPO_ROOT / "weekly/data/latest.json").read_text(encoding="utf-8"))
        parsed = WeeklyBriefing.model_validate(raw)
        self.assertTrue(parsed.date)
        self.assertGreater(len(parsed.science.items), 0)
        self.assertGreater(len(parsed.culture.items), 0)
        self.assertGreater(len(parsed.history.items), 0)


class TestBumpAssets(unittest.TestCase):
    def test_preserves_og_block_and_hashes_local_assets_and_sw(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "shared").mkdir()
            (root / "shared/dep.js").write_text("export const x = 1;\n", encoding="utf-8")
            (root / "app.js").write_text('import { x } from "./shared/dep.js";\nconsole.log(x);\n', encoding="utf-8")
            (root / "styles.css").write_text("body { color: #111; }\n", encoding="utf-8")

            html_path = root / "index.html"
            html_path.write_text(
                "\n".join(
                    [
                        "<!-- og:start -->",
                        '<meta property="og:image" content="https://colintan.dev/og-home.png?v=999">',
                        "<!-- og:end -->",
                        '<link rel="stylesheet" href="./styles.css?v=1">',
                        '<script type="module" src="./app.js?v=1"></script>',
                    ]
                ),
                encoding="utf-8",
            )
            sw_path = root / "sw.js"
            sw_path.write_text(
                'const SW_VERSION = "old";\nconst PRECACHE_URLS = ["/styles.css?v=1"];\n',
                encoding="utf-8",
            )

            updated_html, html_changes = compute_updated_html(html_path, repo_root=root)
            self.assertIn("og-home.png?v=999", updated_html)
            self.assertEqual(len(html_changes), 2)

            updated_sw, sw_changes = compute_updated_sw(sw_path, {"index.html": updated_html}, repo_root=root)
            self.assertEqual(len(sw_changes), 2)
            self.assertIn('const SW_VERSION = "v-', updated_sw)

            # Mutating transitive JS dependency must change app.js module graph hash
            (root / "shared/dep.js").write_text("export const x = 2;\n", encoding="utf-8")
            updated_html_2, _ = compute_updated_html(html_path, repo_root=root)
            self.assertNotEqual(updated_html, updated_html_2)


if __name__ == "__main__":
    unittest.main()
