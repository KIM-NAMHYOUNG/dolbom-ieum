import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import "./client-picker.css";

type Option = { id: string; label: string };
type ClientPickerProps = {
  options: Option[];
  selectedId: string | null;
  query: string;
  onQueryChange: (text: string) => void;
  onSelect: (id: string | null) => void;
  label?: string;
  placeholder?: string;
  allLabel?: string;
  matchOption?: (option: Option, text: string) => boolean;
};

export function normalizeClientSearch(value: string) {
  return value.normalize("NFC").replace(/\s+/g, "").toLowerCase();
}

export default function ClientPicker({ options, selectedId, query, onQueryChange, onSelect,
  label = "대상자 검색 및 선택", placeholder = "전체 대상자 · 이름 검색", allLabel = "전체 대상자", matchOption }: ClientPickerProps) {
  const listId = useId();
  const field = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [position, setPosition] = useState<CSSProperties>({});
  const selected = options.find(option => option.id === selectedId);
  const needle = normalizeClientSearch(query);
  const matches = needle ? options.filter(option => matchOption
    ? matchOption(option, query) : normalizeClientSearch(option.label).includes(needle)) : options;
  const all = { id: null, label: allLabel };
  const choices = needle ? [...matches, all] : [all, ...matches];

  function show() {
    if (!open) {
      setActive(-1);
      setOpen(true);
    }
  }
  function choose(id: string | null) {
    setOpen(false);
    onSelect(id);
  }

  useLayoutEffect(() => {
    if (!open || !field.current) return;
    const anchor = field.current;
    const viewport = window.visualViewport;
    function place() {
      const bounds = anchor.getBoundingClientRect();
      const viewTop = viewport?.offsetTop ?? 0;
      const viewBottom = viewTop + (viewport?.height ?? window.innerHeight);
      if (!bounds.width || bounds.bottom < viewTop || bounds.top > viewBottom) {
        setOpen(false);
        return;
      }
      const below = viewBottom - bounds.bottom - 8;
      const above = bounds.top - viewTop - 8;
      const flip = below < 180 && above > below;
      const leftEdge = viewport?.offsetLeft ?? 0;
      const viewWidth = viewport?.width ?? document.documentElement.clientWidth;
      const width = Math.min(Math.max(bounds.width, 200), viewWidth - 12);
      setPosition({
        width, left: Math.max(leftEdge + 6, Math.min(bounds.left, leftEdge + viewWidth - width - 6)),
        ...(flip ? { bottom: window.innerHeight - bounds.top + 4 } : { top: bounds.bottom + 4 }),
        maxHeight: `min(17rem, ${Math.max(0, flip ? above : below)}px)`,
      });
    }
    function onScroll(event: Event) {
      if (!(event.target instanceof Node && popup.current?.contains(event.target))) place();
    }
    function dismiss(event: PointerEvent) {
      const node = event.target;
      if (node instanceof Node && !anchor.contains(node) && !popup.current?.contains(node)) setOpen(false);
    }
    place();
    const resize = new ResizeObserver(place);
    resize.observe(anchor);
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", place);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      resize.disconnect();
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", place);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
    };
  }, [open]);

  useEffect(() => {
    if (open && active >= 0) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [open, active, listId]);

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      const last = choices.length - 1;
      setActive(index => event.key === "ArrowDown" ? Math.min(open ? index + 1 : 0, last)
        : !open || index < 0 ? last : Math.max(0, index - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (!open) show();
      else if (choices[active]) choose(choices[active].id);
      else if (needle && matches[0]) choose(matches[0].id);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
    }
  }

  return <div className="client-picker" ref={field} onClick={event => {
    if (event.target === event.currentTarget) {
      input.current?.focus();
      show();
    }
  }}>
    <Icon name="search" size={16}/>
    <input ref={input} type="text" role="combobox" aria-label={label} autoComplete="off" spellCheck={false}
      aria-autocomplete="list" aria-expanded={open} aria-controls={open ? listId : undefined}
      aria-activedescendant={open && choices[active] ? `${listId}-${active}` : undefined}
      placeholder={selected?.label ?? placeholder} value={open ? query : selected?.label ?? query}
      onFocus={show} onClick={show} onBlur={() => setOpen(false)} onKeyDown={navigate}
      onChange={event => { setOpen(true); setActive(-1); onQueryChange(event.currentTarget.value); }}/>
    <button className="client-picker-toggle" type="button" tabIndex={-1}
      aria-label={open ? "대상자 목록 닫기" : "대상자 목록 열기"} aria-expanded={open}
      onMouseDown={event => event.preventDefault()}
      onClick={() => { if (open) setOpen(false); else { input.current?.focus(); show(); } }}>
      <Icon name="chevron-down" size={16}/>
    </button>
    {open && createPortal(<div ref={popup} className="client-picker-popup" style={position}
      onMouseDown={event => event.preventDefault()}>
      {needle && !matches.length && <p role="status">일치하는 대상자가 없습니다.</p>}
      <div id={listId} role="listbox" aria-label={label}>
        {choices.map((option, index) => <div key={option.id === null ? "all" : "id-" + option.id}
          id={`${listId}-${index}`} role="option" aria-selected={option.id === selectedId && (!needle || !!selectedId)}
          className="client-picker-option" data-active={index === active || undefined}
          onClick={() => choose(option.id)}>
          <span>{option.label}</span>
          {option.id === selectedId && !needle && <Icon name="check" size={15}/>}
        </div>)}
      </div>
    </div>, document.body)}
  </div>;
}
