"""The real worker with a stand-in for the person detector.

It sees one person walk up to the door and leave the frame, whatever the video
shows, so the expected count is one entry. The model itself is not under test.
"""

from visitspan_processing import worker
from visitspan_processing.pipeline import count_recording
from visitspan_processing.providers.base import DetectorBox

STEPS = 10


class OnePersonEnters:
    def __init__(self, cv2, weights):
        self.sample = 0

    def detect(self, image):
        step = self.sample
        self.sample += 1
        if step >= STEPS:
            return []
        height = 0.30 + 0.04 * step
        foot = 0.60 + 0.04 * step
        return [DetectorBox(0.5, foot - height / 2, height / 2, height, 0.95)]


count_recording.OpenCVPeople = OnePersonEnters
worker.main()
