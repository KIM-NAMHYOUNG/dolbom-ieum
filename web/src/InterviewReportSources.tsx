const ministryGuide = "https://www.mohw.go.kr/boardDownload.es?bid=0019&list_no=1491777&seq=4";

const sources = [
  {
    title: "보건복지부 · 노인맞춤돌봄서비스 상담지",
    href: `${ministryGuide}#page=164`,
    note: "2026년 개정판 서식 제4호, 158쪽. 영역별 상담 내용에 어르신이 직접 하신 말씀을 함께 기록하는 방식을 참고했습니다.",
  },
  {
    title: "보건복지부 · 모니터링 서비스 제공기관 기록지",
    href: `${ministryGuide}#page=210`,
    note: "같은 안내서의 서식 제20호, 204쪽. 대상자 기본사항과 서비스 제공 결과를 구분하는 구성을 참고했습니다.",
  },
  {
    title: "케어포 · 직원 변경 시 상담일지",
    href: "https://www.carefor.co.kr/cs/view_notice.php?cscmgno=1222&rtnUrl=%2Fcs%2Flist_notice.php",
    note: "2022년 가정방문급여 안내에서 면담 일시와 참여자를 상담 내용과 구분해 기록하는 방식을 참고했습니다.",
  },
  {
    title: "Birdie · 방문 기록 안내",
    href: "https://help.birdie.care/en/articles/6331790-how-to-use-birdie-s-client-feed-and-notes",
    note: "2024년 담당자용 안내에서 한 번의 방문에 기록한 관찰 내용과 알림을 따로 확인하는 방식을 참고했습니다.",
  },
];

export default function InterviewReportSources() {
  return <footer>
  <details className="interview-report-sources">
    <summary>양식 참고 자료</summary>
    <p>돌봄이음이 안부 면담을 정리하기 위해 만든 담당자용 서식입니다.</p>
    <ul>
      {sources.map((source) => <li key={source.href}>
        <a href={source.href} target="_blank" rel="noopener noreferrer">{source.title}</a>
        <p>{source.note}</p>
      </li>)}
    </ul>
  </details>
  <p className="interview-print-sources">돌봄이음 자체 서식 · 구성 참고　{sources.map((source, index) => <span key={source.href}>{index > 0 && " / "}<a href={source.href}>{source.title}</a></span>)}</p>
  </footer>;
}
