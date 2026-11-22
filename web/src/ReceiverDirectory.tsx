import { useState } from "react";
import { Check, ChevronDown, Search, UsersRound } from "lucide-react";
import type { SupportPlan } from "./api";

interface Props {
  plans: SupportPlan[];
  selectedId: string;
  loading: boolean;
  locked: boolean;
  onSelect: (id: string) => void;
}

export default function ReceiverDirectory({ plans, selectedId, loading, locked, onSelect }: Props) {
  const [query, setQuery] = useState("");
  const matches = plans.filter(({ client }) => client.alias.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

  return <aside className="rv-directory" aria-labelledby="rv-directory-title">
    <div className="rv-directory-head">
      <h2 id="rv-directory-title"><UsersRound size={17} aria-hidden="true"/>통화 대상자</h2>
      <span>{loading ? "…" : `${plans.length}명`}</span>
    </div>
    {loading ? <p role="status">대상자를 불러오고 있어요…</p>
      : !plans.length ? <p>등록된 대상자가 없어요.</p>
      : <>
        <div className="rv-directory-desktop">
          <label className="rv-search"><Search size={16} aria-hidden="true"/>
            <input type="search" aria-label="대상자 이름 검색" placeholder="이름으로 검색" value={query} onChange={event => setQuery(event.target.value)}/>
          </label>
          <ul>{matches.map(({ client }) => <li key={client.id}>
            <button type="button" aria-pressed={client.id === selectedId} disabled={locked} onClick={() => onSelect(client.id)}>
              <span>{client.alias}</span>
              {client.age_band && <small>{client.age_band}</small>}
              {client.id === selectedId && <Check size={15} aria-hidden="true"/>}
            </button>
          </li>)}</ul>
          {!matches.length && <p role="status">검색 결과가 없어요.</p>}
        </div>
        <div className="rv-directory-mobile"><select id="webcall-client" aria-label="안부를 나눌 분" disabled={locked}
          value={selectedId} onChange={event => onSelect(event.target.value)}>
          <option value="" disabled>대상자를 선택해 주세요</option>
          {plans.map(({ client }) => <option value={client.id} key={client.id}>{client.alias}</option>)}
        </select><ChevronDown size={16} aria-hidden="true"/></div>
      </>}
  </aside>;
}
