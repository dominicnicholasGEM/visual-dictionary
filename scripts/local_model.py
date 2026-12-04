"""Image fingerprints from an open vision model, run on this computer: no API and no cost per image.

search.py rank uses these to score candidates by how closely they resemble known examples.
The model is DINOv2 (Meta, Apache-2.0), downloaded once from Hugging Face (about 350 MB) into
~/.cache/huggingface. On an Apple Silicon Mac it runs on the GPU; elsewhere on the CPU.

Each image is a 200 m NAIP close-up. Only its central part (CROP_FRACTION, 100 m) is used: in a test on
the Leer box the surrounding forest swamped the signal at 200 m. The fingerprint is averaged over
the 8 rotations and flips of the crop, because aerial images have no "up".
"""
import os
from pathlib import Path

import numpy as np

MODEL = "facebook/dinov2-base"
CROP_FRACTION = 0.5
VIEWS = 8


class Embedder:
    """Fingerprints for image files, cached on disk by path and modification time."""

    def __init__(self, cache_path):
        self.cache_path = Path(cache_path)
        self.cache = {}
        if self.cache_path.exists():
            d = np.load(self.cache_path)
            self.cache = dict(zip(d["keys"].tolist(), d["vectors"]))
        self.model = None

    def _load(self):
        os.environ.setdefault("TRANSFORMERS_VERBOSITY", "error")
        import torch
        import torchvision.transforms as T
        from transformers import AutoModel
        self.torch = torch
        self.device = "mps" if torch.backends.mps.is_available() else "cuda" if torch.cuda.is_available() else "cpu"
        self.model = AutoModel.from_pretrained(MODEL).to(self.device).eval()
        self.prep = T.Compose([T.Resize((224, 224)), T.ToTensor(),
                               T.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225])])

    def _embed(self, path):
        from PIL import Image
        torch = self.torch
        img = Image.open(path).convert("RGB")
        w, h = img.size
        mx, my = int(w * (1 - CROP_FRACTION) / 2), int(h * (1 - CROP_FRACTION) / 2)
        img = img.crop((mx, my, w - mx, h - my))
        views = []
        for base in (img, img.transpose(Image.FLIP_LEFT_RIGHT)):
            views += [base.rotate(90 * k) for k in range(4)]
        x = torch.stack([self.prep(v) for v in views]).to(self.device)
        with torch.no_grad():
            hidden = self.model(pixel_values=x).last_hidden_state
            f = torch.cat([hidden[:, 0], hidden[:, 1:].mean(1)], dim=-1).float()   # class token + mean of patches
            f = torch.nn.functional.normalize(f, dim=-1).mean(0)
            return torch.nn.functional.normalize(f, dim=0).cpu().numpy()

    def __call__(self, paths, progress=None):
        """One unit-length fingerprint per path, as rows of an array."""
        keys = ["{}|{}".format(p, int(Path(p).stat().st_mtime)) for p in paths]
        todo = [i for i, k in enumerate(keys) if k not in self.cache]
        if todo:
            if self.model is None:
                self._load()
            for n, i in enumerate(todo, 1):
                self.cache[keys[i]] = self._embed(paths[i])
                if progress and (n % 50 == 0 or n == len(todo)):
                    progress(n, len(todo))
            self.cache_path.parent.mkdir(parents=True, exist_ok=True)
            np.savez(self.cache_path, keys=np.array(list(self.cache)), vectors=np.stack(list(self.cache.values())))
        return np.stack([self.cache[k] for k in keys])


MIN_TO_STANDARDISE = 20


def standardise(S):
    """Rescale each reference's similarities over the candidates: how much more like this reference
    a candidate is than the other candidates are. Every candidate in a search shares the same photo
    flight, season and landscape, and so does a rejected candidate from that search, so raw
    similarities favour same-flight references. In a test on the Leer box, 3 rejected houses from the
    box pushed 161 of 205 candidates down, known shafts included; standardised, they didn't."""
    if S.shape[0] < MIN_TO_STANDARDISE:
        return S
    return (S - S.mean(axis=0)) / (S.std(axis=0) + 1e-9)


def similarity_scores(X, pos, neg=None, k=3):
    """Score each row of X (the candidates of one search) by its resemblance to the positive references.

    score = mean standardised similarity to the k most similar positives. A candidate that looks more
    like a rejected candidate than like any positive loses the difference, so rejections push down
    lookalikes without pulling down things that look more like the target than like anything rejected.
    Returns (scores, index of the most similar positive, index of the most similar negative or None,
    the amount taken off each score)."""
    S_pos = standardise(X @ pos.T)
    kk = min(k, pos.shape[0])
    score = np.sort(S_pos, axis=1)[:, -kk:].mean(axis=1)
    best_pos = S_pos.argmax(axis=1)
    best_neg, penalty = None, np.zeros(len(X))
    if neg is not None and len(neg):
        S_neg = standardise(X @ neg.T)
        best_neg = S_neg.argmax(axis=1)
        penalty = np.maximum(0, S_neg.max(axis=1) - S_pos.max(axis=1))
    return score - penalty, best_pos, best_neg, penalty
