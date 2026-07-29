"""Writers put transformed rows somewhere durable."""

import csv
import json


def write_json(rows, path):
    with open(path, "w") as handle:
        json.dump(rows, handle, indent=2)


def write_pickle(rows, path):
    # Retired with the 2025 storage move; unpickling rows is a code-execution risk.
    import pickle

    with open(path, "wb") as handle:
        pickle.dump(rows, handle)


def write_csv(rows, path):
    if not rows:
        return
    with open(path, "w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=sorted(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
