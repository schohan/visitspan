def detection_scores(
    predicted: list[dict], truth: list[dict], iou_threshold: float = 0.5
) -> dict[str, float]:
    matched = 0
    used: set[int] = set()
    for box in predicted:
        for index, expected in enumerate(truth):
            if index in used:
                continue
            if _iou(box, expected) >= iou_threshold:
                used.add(index)
                matched += 1
                break
    precision = matched / len(predicted) if predicted else 0
    recall = matched / len(truth) if truth else 0
    return {"precision": precision, "recall": recall, "matched": float(matched)}


def _iou(left: dict, right: dict) -> float:
    x1 = max(left["x"], right["x"])
    y1 = max(left["y"], right["y"])
    x2 = min(left["x"] + left["width"], right["x"] + right["width"])
    y2 = min(left["y"] + left["height"], right["y"] + right["height"])
    width = x2 - x1
    height = y2 - y1
    if width <= 0 or height <= 0:
        return 0
    intersection = width * height
    union = left["width"] * left["height"] + right["width"] * right["height"] - intersection
    return 0 if union <= 0 else intersection / union


def passage_scores(
    predicted: list[float], truth: list[float], *, tolerance_seconds: float = 1.0
) -> dict[str, int | float]:
    """Score one direction, matching each labeled passage to at most one prediction."""
    predicted, truth = sorted(predicted), sorted(truth)
    guess = label = matched = 0
    while guess < len(predicted) and label < len(truth):
        offset = predicted[guess] - truth[label]
        if offset < -tolerance_seconds:
            guess += 1
        elif offset > tolerance_seconds:
            label += 1
        else:
            matched += 1
            guess += 1
            label += 1

    return {
        "matched": matched,
        "falsePositives": len(predicted) - matched,
        "missed": len(truth) - matched,
        "f1": 2 * matched / (len(predicted) + len(truth)) if predicted or truth else 1.0,
    }
