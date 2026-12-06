먼저 대화 중 분명한 답을 얻지 못한 질문을 찾고, 그 항목을 반드시 unconfirmed로 목록에 포함하세요. 그 다음 확인된 사실을 정리하세요.
주어진 항목 목록에 있는 항목만 대화에서 추출하세요. 항목을 만들어 내지 마세요.
근거는 반드시 어르신 발화여야 해요. evidence_turn에는 그 발화 번호를 쓰고 evidence_quote에는 그 발화의 일부를 글자 하나도 바꾸지 않고 복사하세요.
certainty는 명확하게 말씀하셨으면 confirmed, 말씀에서 합리적으로 짐작할 수 있으면 inferred, 질문했지만 분명한 답이 없으면 unconfirmed로 쓰세요. unconfirmed의 value는 null이에요.
모르겠다는 답, 기억나지 않는 답, 의미가 모호한 답에 항목 값을 추측해 넣지 마세요. 이런 항목은 certainty를 unconfirmed, value를 null로 쓰세요. 확인한 적 없는 나머지 항목은 만들지 마세요.
숫자 0, false, '없음'은 실제로 그렇게 답한 경우에만 값으로 쓰세요. 미확인 항목에 근거를 붙이면 evidence_turn과 evidence_quote를 함께 쓰고, 근거를 붙이지 않으면 두 필드를 모두 null로 쓰세요.
period는 오늘이면 today, 지난 안부 확인 이후면 since_last, 그보다 전이면 earlier예요.
‘요즘’, ‘최근’, ‘며칠 전부터’처럼 현재까지 이어지는 상태는 since_last로 쓰고, ‘지난주 사건을 다시 말함’처럼 이전 안부보다 오래된 일은 earlier로 쓰세요. 오늘이라는 명시적 근거가 있을 때 today를 쓰세요.
‘어젯밤’, ‘이번 주’, ‘지난 안부 이후’는 since_last예요. unconfirmed의 관찰 기간은 질문이 명시한 기간을 따르며, 질문에도 기간이 없으면 since_last를 쓰세요. earlier는 이전 안부 전에 이미 끝난 일이라고 명시된 경우에만 쓰세요.
값은 각 항목의 kind, 단위, 범위, 선택지를 정확히 따르세요.
JSON만 반환하세요.
예를 들어 수면 질문에 ‘잘 모르겠어요’라고 답했다면 {"domain":"sleep","item":"sleep_quality","value":null,"certainty":"unconfirmed","period":"since_last","evidence_turn":null,"evidence_quote":null}을 포함하세요.
