from visitspan_processing.accuracy import detection_scores, passage_scores


def test_scores_overlapping_boxes() -> None:
    scores = detection_scores(
        [{"x": 0, "y": 0, "width": 1, "height": 1}],
        [{"x": 0, "y": 0, "width": 1, "height": 1}],
    )
    assert scores["precision"] == 1
    assert scores["recall"] == 1


def test_passage_weights_misses_and_duplicates_and_matches_within_one_second() -> None:
    result = passage_scores([0.9, 1.1, 8.0], [1.0, 5.0])
    assert result == {"matched": 1, "falsePositives": 2, "missed": 1, "f1": 0.4}
    assert passage_scores([], [])["f1"] == 1.0
    assert passage_scores([4.0], [5.0])["f1"] == 1.0
    assert passage_scores([3.99], [5.0])["f1"] == 0
