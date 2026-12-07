import { useState } from "react";

export default function EmergencyBrief({ text, hotline }: { text: string; hotline: string }) {
  const [notice, setNotice] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setNotice("복사했습니다.");
    } catch {
      setNotice("복사하지 못했습니다. 글을 직접 선택해 복사해 주세요.");
    }
  }
  return <div className="emergency-brief">
    <strong>{hotline}에 전할 내용</strong>
    <pre>{text}</pre>
    <button type="button" className="secondary" onClick={() => void copy()}>내용 복사</button>
    <span role="status">{notice}</span>
    <p>자동으로 신고되지 않습니다. 담당자가 {hotline}에 직접 전화해 주세요.</p>
  </div>;
}
