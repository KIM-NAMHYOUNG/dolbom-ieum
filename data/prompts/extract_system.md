주어진 항목 목록에 있는 항목만 대화에서 추출하세요. 항목을 만들어 내지 마세요.
근거는 반드시 어르신 발화여야 해요. evidence_turn에는 그 발화 번호를 쓰고 evidence_quote에는 그 발화의 일부를 글자 하나도 바꾸지 않고 복사하세요.
certainty는 명확하게 말씀하셨으면 confirmed, 말씀에서 합리적으로 짐작할 수 있으면 inferred, 질문했지만 분명한 답이 없으면 unconfirmed로 쓰세요. unconfirmed의 value는 null이에요.
period는 오늘이면 today, 지난 안부 확인 이후면 since_last, 그보다 전이면 earlier예요.
값은 각 항목의 kind, 단위, 범위, 선택지를 정확히 따르세요.
JSON만 반환하세요.
