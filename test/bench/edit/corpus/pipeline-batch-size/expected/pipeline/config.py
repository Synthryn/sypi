"""Runtime settings for the ingest pipeline."""

BATCH_SIZE = 500
FLUSH_SECONDS = 5
MAX_RETRIES = 3

SOURCES = [
    "warehouse",
    "local",
]
