import argparse
import json
import math
from datetime import UTC, datetime
from pathlib import Path
from tempfile import TemporaryDirectory

from visitspan_processing.accuracy import passage_scores
from visitspan_processing.config import get_settings
from visitspan_processing.ingestion.metadata import normalize_video
from visitspan_processing.pipeline.count_recording import count_recording
from visitspan_processing.pipeline.direction import door_passages
from visitspan_processing.pipeline.tracks import TrackPath

TARGET_F1 = 0.90
DIRECTIONS = {"entry", "exit"}


def evaluate(manifest: Path, weights: Path) -> dict:
    clips = json.loads(manifest.read_text())
    settings = get_settings()
    source_start = datetime(2000, 1, 1, tzinfo=UTC)
    totals = {
        direction: {"matched": 0, "falsePositives": 0, "missed": 0}
        for direction in sorted(DIRECTIONS)
    }
    results = []
    for clip in clips:
        path = manifest.parent / clip["video"]
        labels = clip["passages"]
        if any(
            row["direction"] not in DIRECTIONS or not math.isfinite(row["time"]) or row["time"] < 0
            for row in labels
        ):
            raise ValueError(f"{path}: labels require entry or exit and a finite clip time")
        predicted: list[tuple[str, float]] = []

        def capture(tracks: list[TrackPath], decisions: dict[str, str]) -> None:
            predicted.extend(
                (passage.direction, passage.point.pts_seconds)
                for passage in door_passages(tracks, decisions)
            )

        with TemporaryDirectory(prefix="visitspan-door-benchmark-") as directory:
            media = normalize_video(
                input_path=str(path),
                output_path=str(Path(directory) / "clip.mp4"),
                source_start=source_start,
                ffmpeg_path=settings.ffmpeg_path,
                ffprobe_path=settings.ffprobe_path,
            )
            count_recording(media["outputPath"], source_start, 8, weights, on_classified=capture)
        scores = {}
        for direction, total in totals.items():
            score = passage_scores(
                [time for kind, time in predicted if kind == direction],
                [row["time"] for row in labels if row["direction"] == direction],
            )
            scores[direction] = score
            for field in total:
                total[field] += int(score[field])
        results.append({"video": clip["video"], "scores": scores})

    summary = {}
    for direction, total in totals.items():
        correct = total["matched"]
        labeled = correct + total["missed"]
        denominator = 2 * correct + total["missed"] + total["falsePositives"]
        summary[direction] = {
            **total,
            "labeled": labeled,
            "f1": 2 * correct / denominator if labeled else None,
        }
    passed = all(row["f1"] is not None and row["f1"] >= TARGET_F1 for row in summary.values())
    return {"targetF1": TARGET_F1, "passed": passed, "summary": summary, "clips": results}


def main() -> int:
    parser = argparse.ArgumentParser(description="Measure door passage F1 on labeled recordings.")
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--weights", type=Path, default=get_settings().video_count_model)
    args = parser.parse_args()
    result = evaluate(args.manifest, args.weights)
    print(json.dumps(result, indent=2))
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
