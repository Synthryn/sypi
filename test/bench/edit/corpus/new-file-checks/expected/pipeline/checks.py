"""Guards that fail loudly before bad rows reach a writer."""


def require_columns(rows, columns):
    for row in rows:
        for column in columns:
            if column not in row:
                raise ValueError(f"missing column: {column}")
