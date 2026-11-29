from pathlib import Path

from visitspan_processing.config import resolve_local_path
from visitspan_processing.pipeline.frames import SampledFrame
from visitspan_processing.providers.base import DetectorBox, PersonDetector

INPUT_SIZE = 640
PERSON_SCORE = 0.30


class OpenCVPeople:
    name = "opencv-yolox"
    model_version = "2022nov"

    def __init__(self, cv2, weights: Path):
        import numpy as np

        if not weights.is_file():
            raise RuntimeError("Install the YOLOX model before counting people (see README)")
        self.cv2 = cv2
        self.np = np
        self.net = cv2.dnn.readNetFromONNX(str(weights))
        grids = []
        strides = []
        for stride in (8, 16, 32):
            cells = np.arange(INPUT_SIZE // stride)
            columns, rows = np.meshgrid(cells, cells)
            grids.append(np.column_stack((columns.ravel(), rows.ravel())))
            strides.extend([stride] * columns.size)
        self.grid = np.concatenate(grids)
        self.strides = np.array(strides)[:, None]

    def detect(self, image) -> list[DetectorBox]:
        height, width = image.shape[:2]
        scale = INPUT_SIZE / max(height, width)
        resized = self.cv2.resize(
            image, (max(1, round(width * scale)), max(1, round(height * scale)))
        )
        canvas = self.np.full((INPUT_SIZE, INPUT_SIZE, 3), 114, dtype=self.np.uint8)
        canvas[: resized.shape[0], : resized.shape[1]] = resized
        self.net.setInput(self.cv2.dnn.blobFromImage(canvas))
        rows = self.net.forward()[0]

        # YOLOX exports offsets relative to the feature grid. COCO class zero is person.
        scores = rows[:, 4] * rows[:, 5]
        candidates = scores >= PERSON_SCORE
        size = self.np.exp(rows[candidates, 2:4]) * self.strides[candidates]
        centers = (rows[candidates, :2] + self.grid[candidates]) * self.strides[candidates]
        boxes = self.np.concatenate((centers - size / 2, size), axis=1)
        confidence = scores[candidates]
        keep = self.cv2.dnn.NMSBoxes(boxes.tolist(), confidence.tolist(), PERSON_SCORE, 0.45)

        detections = []
        for index in keep:
            x, y, w, h = boxes[index] / scale
            left = max(0.0, x)
            top = max(0.0, y)
            right = min(width, x + w)
            bottom = min(height, y + h)
            if right > left and bottom > top:
                detections.append(
                    DetectorBox(
                        left / width,
                        top / height,
                        (right - left) / width,
                        (bottom - top) / height,
                        float(confidence[index]),
                    )
                )
        return detections


class OpenCVFrameDetector(PersonDetector):
    name = OpenCVPeople.name
    model_version = OpenCVPeople.model_version

    def __init__(self, weights: Path) -> None:
        try:
            import cv2
        except ImportError as error:
            raise RuntimeError("Install the processing 'counting' extra") from error

        self.model = OpenCVPeople(cv2, weights)

    def process(self, frame: SampledFrame) -> list[DetectorBox]:
        image = None
        if frame.image_path:
            image = self.model.cv2.imread(str(resolve_local_path(frame.image_path)))
        if image is None:
            raise RuntimeError("Could not read a sampled video frame")
        return self.model.detect(image)
