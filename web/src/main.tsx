import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./fonts.css";
import "./style.css";
import "./interview-report.css";
import "./product.css";
import "./service-layout.css";

const root = document.getElementById("root");
if (!root) throw new Error("화면을 표시할 위치가 없습니다.");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
