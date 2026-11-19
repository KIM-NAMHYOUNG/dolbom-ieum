"""Request-local Korean identifier masking for the synthetic demo."""

from collections.abc import Iterable, Sequence
import re


_TOKEN = re.compile(r"\[\[PRIVATE_[0-9]+\]\]")
_TOKEN_MARKER = re.compile(r"PRIVATE_[0-9]+", re.IGNORECASE)
_WORD_END = r"(?![가-힣A-Za-z0-9])"
_INTRO_ENDING = r"(?:입니다|이에요|예요|에요|이고요|고요|이라고|라고)"
_ENDING = rf"(?:{_INTRO_ENDING}|(?:님|씨)?(?:에게|한테|께서|의|은|는|이|가|을|를|와|과|도|만)?)"
_SURNAMES = (
    "김이박최정강조윤장임한오서신권황안송전홍유류고문양손배백허남심노하곽성차주우구민진지엄채"
    "원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모탁국어은편용예봉경사부태목계"
)
_KOREAN_NAME = rf"(?P<name>[{_SURNAMES}](?:[가-힣]{{2}}|[가-힣]|[가-힣]{{3}}))"
_NAME_INTROS = (
    re.compile(
        rf"(?<![가-힣])(?:이름|성함|성명)(?:(?:은|이)?[ \t]+|[ \t]*[:：][ \t]*)"
        rf"{_KOREAN_NAME}(?={_ENDING}{_WORD_END})"
    ),
    re.compile(
        rf"(?<![가-힣])(?:저는|나는|(?:딸|아들|남편|아내|보호자|가족)(?:은|는|이|가)?)[ \t]+"
        rf"{_KOREAN_NAME}(?={_INTRO_ENDING}{_WORD_END})"
    ),
)
_PHONE = (
    r"(?<![0-9+\-])(?:\+82[ .\-]?(?:10|1[16789]|2|[3-6][1-5]|70)|"
    r"0(?:10|1[16789]|2|[3-6][1-5]|70))[ .\-]?[0-9]{3,4}[ .\-]?[0-9]{4}(?![0-9])"
)
_REGION = (
    r"(?:서울(?:특별시|시)?|부산(?:광역시|시)?|대구(?:광역시|시)?|인천(?:광역시|시)?|"
    r"광주(?:광역시|시)?|대전(?:광역시|시)?|울산(?:광역시|시)?|세종(?:특별자치시|시)?|"
    r"경기도|강원(?:특별자치도|도)|충청[남북]도|전라[남북]도|전북특별자치도|경상[남북]도|제주(?:특별자치도|도))"
)
_AREA = r"[가-힣]{1,16}(?:시|군|구|읍|면|동|리)"
_LOT_AREA = r"[가-힣0-9]{1,16}(?:동|리|가)"
_ROAD = r"[가-힣A-Za-z0-9]{1,20}(?:대로|로|길)(?:[0-9]{1,4}(?:번길|길))?"
_ADDRESS_START = r"(?<![가-힣A-Za-z0-9])"
_BUILDING_NO = r"[0-9]{1,5}(?:-[0-9]{1,5})?(?![0-9\-])"
_UNIT = r"[ \t,]+[0-9]{1,5}[ \t]*(?:동|층|호)"
_ADDRESS_END = r"(?=$|[\s,.)!?]|(?:에|에서|입니다|이에요|예요))"
_NOT_QUANTITY = (
    r"(?![ \t]*(?:(?:mg|ml|mcg|µg|g)(?![A-Za-z])|밀리그램|밀리리터|그램|캡슐|"
    r"정|알|끼|개|회|분|초|년|월|일|시|팩|봉|잔|번(?!지)|%))"
)
_ROAD_ADDRESS = (
    rf"{_ADDRESS_START}(?:{_REGION}[ \t]+)?(?:{_AREA}[ \t]+){{0,4}}"
    rf"{_ROAD}[ \t]*{_BUILDING_NO}{_NOT_QUANTITY}(?:{_UNIT}){{0,3}}{_ADDRESS_END}"
)
_LOT_ADDRESS = (
    rf"{_ADDRESS_START}(?:{_REGION}[ \t]+(?:{_AREA}[ \t]+){{0,3}}|(?:{_AREA}[ \t]+){{1,3}})"
    rf"{_LOT_AREA}[ \t]+{_BUILDING_NO}(?:번지)?{_NOT_QUANTITY}(?:{_UNIT}){{0,3}}{_ADDRESS_END}"
)
_NAMED_BUILDING = (
    rf"{_ADDRESS_START}(?:[가-힣A-Za-z0-9]{{1,20}}[ \t]*)?(?:아파트|빌라|오피스텔)"
    rf"(?:{_UNIT}){{1,3}}{_ADDRESS_END}"
)


class Pseudonymizer:
    """Mask exact variants consistently within one request and keep the map local."""

    def __init__(self, texts: Sequence[str], known_identifiers: Iterable[str] = ()):
        names = {item.strip() for item in known_identifiers if item.strip()}
        names.update(match["name"] for text in texts for pattern in _NAME_INTROS for match in pattern.finditer(text))
        patterns = [_ROAD_ADDRESS, _LOT_ADDRESS, _NAMED_BUILDING, _PHONE]
        if names:
            listed = "|".join(re.escape(name) for name in sorted(names, key=lambda name: (-len(name), name)))
            patterns.append(rf"(?<![가-힣A-Za-z0-9])(?:{listed})(?={_ENDING}{_WORD_END})")
        self.pattern = re.compile("|".join(patterns), re.IGNORECASE)
        self.reserved = {match[0] for text in texts for match in _TOKEN.finditer(text)}
        self.tokens: dict[str, str] = {}
        self.originals: dict[str, str] = {}
        self.next_id = 1

    def redact(self, text: str) -> str:
        def mask(match: re.Match[str]) -> str:
            original = match[0]
            if original not in self.tokens:
                token = f"[[PRIVATE_{self.next_id}]]"
                while token in self.reserved:
                    self.next_id += 1
                    token = f"[[PRIVATE_{self.next_id}]]"
                self.next_id += 1
                self.tokens[original] = token
                self.originals[token] = original
            return self.tokens[original]

        return self.pattern.sub(mask, text)

    def restore_quote(self, quote: str) -> str:
        return _TOKEN.sub(lambda match: self.originals.get(match[0], match[0]), quote)

    def unsafe_dialogue(self, text: str) -> bool:
        return bool(_TOKEN_MARKER.search(text) or self.pattern.search(text)
                    or any(pattern.search(text) for pattern in _NAME_INTROS))
