"""Row-level transforms applied between fetch and write."""


def drop_empty(rows):
    return [row for row in rows if any(row.values())]


def rename_keys(rows, mapping):
    return [{mapping.get(key, key): value for key, value in row.items()} for row in rows]
