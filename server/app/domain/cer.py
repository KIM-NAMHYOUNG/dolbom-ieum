import unicodedata


def cer(reference: str, hypothesis: str) -> float:
    """Character error rate. Spaces and punctuation do not count."""
    def normalize(text: str) -> str:
        return "".join(
            char for char in unicodedata.normalize("NFC", text)
            if not char.isspace() and not unicodedata.category(char).startswith("P")
        )

    reference, hypothesis = normalize(reference), normalize(hypothesis)
    if not reference:
        return 0.0 if not hypothesis else 1.0
    previous = list(range(len(hypothesis) + 1))
    for row, expected in enumerate(reference, start=1):
        current = [row]
        for column, actual in enumerate(hypothesis, start=1):
            current.append(min(
                current[-1] + 1,
                previous[column] + 1,
                previous[column - 1] + (expected != actual),
            ))
        previous = current
    return previous[-1] / len(reference)
