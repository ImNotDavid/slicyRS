"""Names for filament colours in messages: "black PLA" instead of "#111111". Keep in step with frontend/src/colours.ts."""
NAMES = [("black", "#111111"), ("white", "#f4f4f4"), ("grey", "#8a8a8a"), ("silver", "#c0c0c0"), ("red", "#d0242b"), ("orange", "#f07a1a"),
         ("yellow", "#f5d000"), ("green", "#2f9e44"), ("blue", "#1f5fd6"), ("light blue", "#58a6ff"), ("purple", "#7b3fbf"), ("pink", "#f06aa6"),
         ("brown", "#7a4b2a"), ("beige", "#d8c3a0"), ("gold", "#c9a227"), ("transparent", "#e8eef2")]


def _rgb(colour: str) -> tuple[int, int, int]:
    n = int(colour.lstrip("#")[:6].ljust(6, "0"), 16)
    return (n >> 16) & 255, (n >> 8) & 255, n & 255


def name(colour: str) -> str:
    """The nearest name for a colour a printer reports; the text itself if it is not a colour."""
    try:
        r, g, b = _rgb(colour)
    except ValueError:
        return colour
    return min(NAMES, key=lambda c: 2 * (r - _rgb(c[1])[0]) ** 2 + 4 * (g - _rgb(c[1])[1]) ** 2 + 3 * (b - _rgb(c[1])[2]) ** 2)[0]


def describe(material: str, colour: str | None) -> str:
    """"black PLA", or just "PLA" when any colour will do."""
    return material if not colour or colour == "any" else f"{name(colour)} {material}"
