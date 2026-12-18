(() => {
  "use strict";

  const SHEET_URL =
    "https://script.google.com/macros/s/AKfycbzimGnZoHCp52NrT6jjk-B7tluUTojoGG54_VA679IBQFaCUS6k9MOZa_ykSoHKlxCb0A/exec";
  const EXAM_DURATION_SEC = 50 * 60;
  const MAX_VIOLATIONS = 3;
  const DECODE_KEY = "VL11-THPTQG-2025-KEY";
  const DRAFT_PREFIX = "vl11_exam_draft_v1_";
  const ACTIVE_EXAM_KEY = "vl11_active_exam_v1";
  const LAST_NAME_KEY = "vl11_student_name_v1";
  const P2_SCORE_TABLE = [0, 0.1, 0.25, 0.5, 1.0];

  const state = {
    manifest: null,
    selectedExamId: "de_01",
    currentExamId: null,
    studentName: "",
    startTime: 0,
    endTime: 0,
    answers: createEmptyAnswers(),
    tabSwitchCount: 0,
    isExamActive: false,
    isSubmitted: false,
    timerId: null,
    hasEnteredFullscreen: false,
    examStartedAtMs: 0,
    lastViolationAt: 0,
    lastPayload: null,
    lastReportText: "",
    reviewItems: [],
    reviewFilter: "all",
  };

  const dom = {};

  function createEmptyAnswers() {
    return {
      p1: Array(18).fill(""),
      p2: Array.from({ length: 4 }, () => ({ a: "", b: "", c: "", d: "" })),
      p3: Array(6).fill(""),
    };
  }

  function cacheDom() {
    const ids = [
      "startScreen",
      "examScreen",
      "resultScreen",
      "studentNameInput",
      "nameError",
      "examGrid",
      "draftHint",
      "startBtn",
      "clearDraftBtn",
      "headerExamTitle",
      "headerStudentName",
      "progressPill",
      "violationPill",
      "violationCountText",
      "timerPill",
      "timerDisplay",
      "fullscreenBtn",
      "submitTopBtn",
      "submitBottomBtn",
      "pdfPane",
      "sheetPane",
      "pdfFrame",
      "pdfFallbackLink",
      "answerSheet",
      "part1Container",
      "part2Container",
      "part3Container",
      "resultExamBadge",
      "resultStudentTitle",
      "resultMetaLine",
      "totalScoreText",
      "p1ScoreText",
      "p2ScoreText",
      "p3ScoreText",
      "syncStatusText",
      "retrySendBtn",
      "copyReportBtn",
      "newExamBtn",
      "reviewContainer",
      "confirmModal",
      "confirmMessage",
      "confirmCancelBtn",
      "confirmSubmitBtn",
      "violationModal",
      "violationTitle",
      "violationMessage",
      "violationAckBtn",
      "toast",
    ];
    ids.forEach((id) => {
      dom[id] = document.getElementById(id);
    });
    dom.tabBtns = Array.from(document.querySelectorAll(".tab-btn"));
    dom.filterBtns = Array.from(document.querySelectorAll(".filter-btn"));
  }

  function isDesktopDevice() {
    return window.matchMedia("(pointer: fine)").matches && window.innerWidth >= 768;
  }

  function round2(num) {
    return Math.round((num + Number.EPSILON) * 100) / 100;
  }

  function formatScore(num) {
    return round2(num).toFixed(2).replace(".", ",");
  }

  function formatTimeMMSS(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }

  function formatDurationLabel(seconds) {
    const s = Math.max(0, Math.round(seconds));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m} phút ${String(rem).padStart(2, "0")} giây`;
  }

  function normalizeNumericAnswer(raw) {
    if (typeof raw !== "string") return "";
    return raw.trim().replace(/\s+/g, "").replace(/,/g, ".");
  }

  function isNumericMatch(userRaw, keyRaw) {
    const uStr = normalizeNumericAnswer(userRaw);
    const kStr = normalizeNumericAnswer(keyRaw);
    if (!uStr || !kStr) return false;
    const uNum = Number(uStr);
    const kNum = Number(kStr);
    if (Number.isFinite(uNum) && Number.isFinite(kNum)) {
      return Math.abs(uNum - kNum) <= 1e-9;
    }
    return uStr.toLowerCase() === kStr.toLowerCase();
  }

  function decodeExamPayload(payloadBase64) {
    const binary = atob(payloadBase64);
    const bytes = new Uint8Array(binary.length);
    const keyBytes = new TextEncoder().encode(DECODE_KEY);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i) ^ keyBytes[i % keyBytes.length];
    }
    const jsonText = new TextDecoder("utf-8").decode(bytes);
    return JSON.parse(jsonText);
  }

  async function loadManifest() {
    try {
      const resp = await fetch("answers.json", { cache: "no-store" });
      if (resp.ok) {
        return await resp.json();
      }
    } catch (_) {
      // Fallback to answers.data.js when opened offline or fetch fails
    }
    if (window.__EXAM_MANIFEST__) {
      return window.__EXAM_MANIFEST__;
    }
    throw new Error("Không tải được dữ liệu đề thi (answers.json).");
  }

  function getDraftKey(examId) {
    return `${DRAFT_PREFIX}${examId}`;
  }

  function readDraft(examId) {
    try {
      const raw = localStorage.getItem(getDraftKey(examId));
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function saveDraft() {
    if (!state.currentExamId || state.isSubmitted) return;
    try {
      const draft = {
        name: state.studentName,
        examId: state.currentExamId,
        startTime: state.startTime,
        endTime: state.endTime,
        answers: state.answers,
        tabSwitchCount: state.tabSwitchCount,
      };
      localStorage.setItem(getDraftKey(state.currentExamId), JSON.stringify(draft));
      localStorage.setItem(ACTIVE_EXAM_KEY, state.currentExamId);
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  function clearDraft(examId) {
    try {
      localStorage.removeItem(getDraftKey(examId));
      if (localStorage.getItem(ACTIVE_EXAM_KEY) === examId) {
        localStorage.removeItem(ACTIVE_EXAM_KEY);
      }
    } catch (_) {
      // Ignore storage errors
    }
  }

  function renderExamGrid() {
    const exams = Object.values(state.manifest.exams);
    dom.examGrid.innerHTML = "";
    exams.forEach((exam) => {
      const draft = readDraft(exam.id);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `exam-card-btn${exam.id === state.selectedExamId ? " selected" : ""}`;
      btn.dataset.examId = exam.id;
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", exam.id === state.selectedExamId ? "true" : "false");

      const title = document.createElement("span");
      title.className = "exam-card-title";
      title.textContent = exam.title;

      const sub = document.createElement("span");
      sub.className = "exam-card-sub";
      sub.textContent = "50 phút · 28 câu";

      btn.appendChild(title);
      btn.appendChild(sub);

      if (draft) {
        const tag = document.createElement("span");
        tag.className = "exam-card-draft";
        tag.textContent = "Đang làm dở";
        btn.appendChild(tag);
      }

      btn.addEventListener("click", () => {
        state.selectedExamId = exam.id;
        renderExamGrid();
        updateStartDraftNotice();
      });

      dom.examGrid.appendChild(btn);
    });
    updateStartDraftNotice();
  }

  function updateStartDraftNotice() {
    const draft = readDraft(state.selectedExamId);
    if (draft) {
      const remainSec = Math.max(0, Math.floor((draft.endTime - Date.now()) / 1000));
      dom.draftHint.textContent = `Có bài làm dở (còn ${formatTimeMMSS(remainSec)})`;
      dom.draftHint.classList.remove("hidden");
      dom.clearDraftBtn.classList.remove("hidden");
      dom.startBtn.textContent = "Tiếp tục làm bài";
      if (!dom.studentNameInput.value.trim() && draft.name) {
        dom.studentNameInput.value = draft.name;
      }
    } else {
      dom.draftHint.classList.add("hidden");
      dom.clearDraftBtn.classList.add("hidden");
      dom.startBtn.textContent = "Bắt đầu làm bài";
    }
  }

  function renderAnswerSheet() {
    // Part 1
    dom.part1Container.innerHTML = "";
    for (let i = 0; i < 18; i += 1) {
      const row = document.createElement("div");
      row.className = "p1-row";

      const label = document.createElement("span");
      label.className = "q-num";
      label.textContent = `Câu ${i + 1}`;

      const group = document.createElement("div");
      group.className = "choice-group";
      ["A", "B", "C", "D"].forEach((opt) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `choice-btn${state.answers.p1[i] === opt ? " active" : ""}`;
        btn.textContent = opt;
        btn.addEventListener("click", () => {
          state.answers.p1[i] = state.answers.p1[i] === opt ? "" : opt;
          Array.from(group.children).forEach((child) => {
            child.classList.toggle("active", child.textContent === state.answers.p1[i]);
          });
          onAnswerChanged();
        });
        group.appendChild(btn);
      });

      row.appendChild(label);
      row.appendChild(group);
      dom.part1Container.appendChild(row);
    }

    // Part 2
    dom.part2Container.innerHTML = "";
    for (let qIdx = 0; qIdx < 4; qIdx += 1) {
      const card = document.createElement("div");
      card.className = "p2-card";

      const title = document.createElement("div");
      title.className = "p2-title";
      title.textContent = `Câu ${qIdx + 1}`;

      const grid = document.createElement("div");
      grid.className = "p2-items";

      ["a", "b", "c", "d"].forEach((letter) => {
        const item = document.createElement("div");
        item.className = "p2-item";

        const lbl = document.createElement("span");
        lbl.className = "p2-letter";
        lbl.textContent = `${letter})`;

        const tfGroup = document.createElement("div");
        tfGroup.className = "tf-group";

        const btnTrue = document.createElement("button");
        btnTrue.type = "button";
        btnTrue.className = `tf-btn${state.answers.p2[qIdx][letter] === "Đ" ? " active-true" : ""}`;
        btnTrue.textContent = "Đúng";

        const btnFalse = document.createElement("button");
        btnFalse.type = "button";
        btnFalse.className = `tf-btn${state.answers.p2[qIdx][letter] === "S" ? " active-false" : ""}`;
        btnFalse.textContent = "Sai";

        const syncButtons = () => {
          const val = state.answers.p2[qIdx][letter];
          btnTrue.classList.toggle("active-true", val === "Đ");
          btnFalse.classList.toggle("active-false", val === "S");
        };

        btnTrue.addEventListener("click", () => {
          state.answers.p2[qIdx][letter] = state.answers.p2[qIdx][letter] === "Đ" ? "" : "Đ";
          syncButtons();
          onAnswerChanged();
        });

        btnFalse.addEventListener("click", () => {
          state.answers.p2[qIdx][letter] = state.answers.p2[qIdx][letter] === "S" ? "" : "S";
          syncButtons();
          onAnswerChanged();
        });

        tfGroup.appendChild(btnTrue);
        tfGroup.appendChild(btnFalse);
        item.appendChild(lbl);
        item.appendChild(tfGroup);
        grid.appendChild(item);
      });

      card.appendChild(title);
      card.appendChild(grid);
      dom.part2Container.appendChild(card);
    }

    // Part 3
    dom.part3Container.innerHTML = "";
    for (let i = 0; i < 6; i += 1) {
      const item = document.createElement("div");
      item.className = "p3-item";

      const lbl = document.createElement("label");
      lbl.className = "q-num";
      lbl.setAttribute("for", `p3_input_${i + 1}`);
      lbl.textContent = `Câu ${i + 1}`;

      const input = document.createElement("input");
      input.type = "text";
      input.id = `p3_input_${i + 1}`;
      input.className = "p3-input";
      input.setAttribute("inputmode", "decimal");
      input.setAttribute("autocomplete", "off");
      input.placeholder = "Nhập số";
      input.maxLength = 12;
      input.value = state.answers.p3[i] || "";

      input.addEventListener("input", () => {
        state.answers.p3[i] = input.value;
        onAnswerChanged();
      });

      item.appendChild(lbl);
      item.appendChild(input);
      dom.part3Container.appendChild(item);
    }

    updateProgressCount();
  }

  function countAnsweredQuestions() {
    let done = 0;
    state.answers.p1.forEach((v) => {
      if (v) done += 1;
    });
    state.answers.p2.forEach((obj) => {
      if (obj.a || obj.b || obj.c || obj.d) done += 1;
    });
    state.answers.p3.forEach((v) => {
      if (v.trim() !== "") done += 1;
    });
    return done;
  }

  function updateProgressCount() {
    dom.progressPill.textContent = `Đã làm ${countAnsweredQuestions()}/28`;
  }

  function onAnswerChanged() {
    updateProgressCount();
    saveDraft();
  }

  function updateViolationBadge() {
    dom.violationCountText.textContent = String(state.tabSwitchCount);
    dom.violationPill.classList.toggle("hidden", state.tabSwitchCount === 0);
  }

  async function tryRequestFullscreen() {
    if (!isDesktopDevice()) return;
    const el = document.documentElement;
    if (!el.requestFullscreen || document.fullscreenElement) return;
    try {
      await el.requestFullscreen();
      state.hasEnteredFullscreen = true;
    } catch (_) {
      // Trình duyệt có thể chặn nếu không phải thao tác trực tiếp
    }
  }

  function switchMobileTab(tabName) {
    dom.tabBtns.forEach((btn) => {
      const active = btn.dataset.tab === tabName;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    dom.pdfPane.classList.toggle("active-pane", tabName === "pdf");
    dom.sheetPane.classList.toggle("active-pane", tabName === "sheet");
  }

  function startTimer() {
    stopTimer();
    const tick = () => {
      if (!state.isExamActive || state.isSubmitted) return;
      const remainSec = Math.ceil((state.endTime - Date.now()) / 1000);
      if (remainSec <= 0) {
        dom.timerDisplay.textContent = "00:00";
        submitExam({ reason: "Hết thời gian làm bài (50 phút)" });
        return;
      }
      dom.timerDisplay.textContent = formatTimeMMSS(remainSec);
      dom.timerPill.classList.toggle("warning", remainSec <= 600 && remainSec > 300);
      dom.timerPill.classList.toggle("danger", remainSec <= 300);
    };
    tick();
    state.timerId = window.setInterval(tick, 1000);
  }

  function stopTimer() {
    if (state.timerId !== null) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
  }

  function beginExam(examId, name, draftToRestore = null) {
    const examMeta = state.manifest.exams[examId];
    if (!examMeta) return;

    state.currentExamId = examId;
    state.studentName = name;
    state.isExamActive = true;
    state.isSubmitted = false;
    state.hasEnteredFullscreen = Boolean(document.fullscreenElement);
    state.examStartedAtMs = Date.now();
    state.lastViolationAt = 0;

    try {
      localStorage.setItem(LAST_NAME_KEY, name);
    } catch (_) {
      // Ignore
    }

    if (draftToRestore) {
      state.startTime = draftToRestore.startTime || Date.now();
      state.endTime = draftToRestore.endTime || state.startTime + EXAM_DURATION_SEC * 1000;
      state.answers = {
        p1: Array.isArray(draftToRestore.answers?.p1)
          ? draftToRestore.answers.p1.slice(0, 18)
          : Array(18).fill(""),
        p2: Array.isArray(draftToRestore.answers?.p2)
          ? draftToRestore.answers.p2.slice(0, 4).map((x) => ({
              a: x?.a || "",
              b: x?.b || "",
              c: x?.c || "",
              d: x?.d || "",
            }))
          : createEmptyAnswers().p2,
        p3: Array.isArray(draftToRestore.answers?.p3)
          ? draftToRestore.answers.p3.slice(0, 6)
          : Array(6).fill(""),
      };
      state.tabSwitchCount = Number(draftToRestore.tabSwitchCount) || 0;
    } else {
      state.startTime = Date.now();
      state.endTime = state.startTime + EXAM_DURATION_SEC * 1000;
      state.answers = createEmptyAnswers();
      state.tabSwitchCount = 0;
    }

    saveDraft();

    dom.headerExamTitle.textContent = examMeta.title;
    dom.headerStudentName.textContent = name;
    dom.pdfFrame.src = `${examMeta.pdf}#toolbar=1&navpanes=0`;
    dom.pdfFallbackLink.href = examMeta.pdf;
    dom.submitTopBtn.disabled = false;
    dom.submitBottomBtn.disabled = false;
    dom.submitTopBtn.textContent = "Nộp bài";
    dom.submitBottomBtn.textContent = "Nộp bài thi";

    renderAnswerSheet();
    updateViolationBadge();
    switchMobileTab("pdf");

    dom.startScreen.classList.add("hidden");
    dom.resultScreen.classList.add("hidden");
    dom.examScreen.classList.remove("hidden");

    if (Date.now() >= state.endTime) {
      submitExam({ reason: "Hết thời gian làm bài (50 phút)" });
      return;
    }

    startTimer();
    if (!draftToRestore) {
      tryRequestFullscreen();
    }
  }

  function recordViolation(source) {
    if (!state.isExamActive || state.isSubmitted) return;
    const now = Date.now();
    // Tránh đếm trùng nhiều sự kiện liên tiếp (blur + visibilitychange + fullscreenchange)
    if (now - state.lastViolationAt < 1500) return;
    state.lastViolationAt = now;

    state.tabSwitchCount += 1;
    updateViolationBadge();
    saveDraft();

    if (state.tabSwitchCount > MAX_VIOLATIONS) {
      dom.violationModal.classList.add("hidden");
      dom.confirmModal.classList.add("hidden");
      submitExam({ reason: "Tự động nộp do vi phạm", autoViolation: true });
      return;
    }

    const count = state.tabSwitchCount;
    dom.violationTitle.textContent = `Bạn đã rời khỏi màn hình làm bài (lần ${count}/${MAX_VIOLATIONS})`;
    dom.violationMessage.textContent =
      count === MAX_VIOLATIONS
        ? `Cảnh báo lần cuối (${source}): Nếu rời màn hình thêm 1 lần nữa, hệ thống sẽ tự động nộp bài ngay lập tức.`
        : `Hệ thống ghi nhận bạn đã rời khỏi màn hình thi (${source}). Quá ${MAX_VIOLATIONS} lần bài thi sẽ tự động nộp.`;
    dom.violationModal.classList.remove("hidden");
  }

  function handleVisibilityChange() {
    if (!state.isExamActive || state.isSubmitted) return;
    if (document.hidden) {
      recordViolation("chuyển tab / ẩn trình duyệt");
    }
  }

  function handleWindowBlur() {
    if (!state.isExamActive || state.isSubmitted) return;
    // Chờ 50ms để document.activeElement cập nhật khi người dùng click vào iframe PDF
    window.setTimeout(() => {
      if (!state.isExamActive || state.isSubmitted) return;
      const active = document.activeElement;
      if (active && (active === dom.pdfFrame || active.tagName === "IFRAME")) {
        return;
      }
      if (document.hasFocus()) return;
      recordViolation("rời cửa sổ làm bài");
    }, 50);
  }

  function handleFullscreenChange() {
    if (document.fullscreenElement) {
      state.hasEnteredFullscreen = true;
      return;
    }
    if (!state.isExamActive || state.isSubmitted) return;
    if (!state.hasEnteredFullscreen) return;
    if (Date.now() - state.examStartedAtMs < 1000) return;
    recordViolation("thoát toàn màn hình");
  }

  function handleContextMenu(e) {
    if (!state.isExamActive || state.isSubmitted) return;
    if (e.target.closest("#sheetPane") || e.target.closest(".exam-header")) {
      e.preventDefault();
    }
  }

  function handleClipboardBlock(e) {
    if (!state.isExamActive || state.isSubmitted) return;
    if (e.target.classList && e.target.classList.contains("p3-input")) {
      if (e.type === "paste") e.preventDefault();
      return;
    }
    e.preventDefault();
  }

  function handleKeyDown(e) {
    if (!state.isExamActive || state.isSubmitted) return;
    const key = (e.key || "").toLowerCase();
    const ctrlOrCmd = e.ctrlKey || e.metaKey;

    if (key === "f12") {
      e.preventDefault();
      return;
    }
    if (ctrlOrCmd && e.shiftKey && ["i", "j", "c"].includes(key)) {
      e.preventDefault();
      return;
    }
    if (ctrlOrCmd && ["u", "c", "v", "x"].includes(key)) {
      e.preventDefault();
    }
  }

  function gradeExam(examKey) {
    const reviewItems = [];
    let part1Score = 0;
    let part2Score = 0;
    let part3Score = 0;
    const wrongList = [];

    // Phần I
    const p1Summary = [];
    examKey.part1.forEach((item, idx) => {
      const userAns = state.answers.p1[idx] || "-";
      const correct = userAns === item.answer;
      const earned = correct ? 0.25 : 0;
      part1Score += earned;
      p1Summary.push(`${idx + 1}:${userAns}`);
      if (!correct) {
        wrongList.push(`I.${idx + 1}(${userAns}->${item.answer})`);
      }
      reviewItems.push({
        part: 1,
        q: idx + 1,
        status: correct ? "correct" : "wrong",
        earned,
        maxScore: 0.25,
        userAns,
        correctAns: item.answer,
        solution: item.solution,
        ref: item.ref,
      });
    });

    // Phần II
    const p2Summary = [];
    examKey.part2.forEach((qObj, qIdx) => {
      let correctSubs = 0;
      const subDetails = {};
      const subStrs = [];
      ["a", "b", "c", "d"].forEach((letter) => {
        const userVal = state.answers.p2[qIdx][letter] || "-";
        const keyVal = qObj.items[letter].answer;
        const ok = userVal === keyVal;
        if (ok) correctSubs += 1;
        subStrs.push(`${letter}${userVal}`);
        if (!ok) {
          wrongList.push(`II.${qIdx + 1}${letter}(${userVal}->${keyVal})`);
        }
        subDetails[letter] = {
          userAns: userVal,
          correctAns: keyVal,
          ok,
          solution: qObj.items[letter].solution,
        };
      });
      const earned = P2_SCORE_TABLE[correctSubs];
      part2Score += earned;
      p2Summary.push(`C${qIdx + 1}[${subStrs.join(",")}]`);
      reviewItems.push({
        part: 2,
        q: qIdx + 1,
        status: correctSubs === 4 ? "correct" : correctSubs > 0 ? "partial" : "wrong",
        earned,
        maxScore: 1.0,
        correctSubs,
        subDetails,
        ref: qObj.ref,
      });
    });

    // Phần III
    const p3Summary = [];
    examKey.part3.forEach((item, idx) => {
      const userAns = state.answers.p3[idx].trim();
      const correct = isNumericMatch(userAns, item.answer);
      const earned = correct ? 0.25 : 0;
      part3Score += earned;
      p3Summary.push(`${idx + 1}:${userAns || "-"}`);
      if (!correct) {
        wrongList.push(`III.${idx + 1}(${userAns || "-"}->${item.answer})`);
      }
      reviewItems.push({
        part: 3,
        q: idx + 1,
        status: correct ? "correct" : "wrong",
        earned,
        maxScore: 0.25,
        userAns: userAns || "(Bỏ trống)",
        correctAns: item.answer,
        solution: item.solution,
        ref: item.ref,
      });
    });

    part1Score = round2(part1Score);
    part2Score = round2(part2Score);
    part3Score = round2(part3Score);
    const totalScore = round2(part1Score + part2Score + part3Score);

    return {
      totalScore,
      part1Score,
      part2Score,
      part3Score,
      reviewItems,
      summaryText: {
        p1: p1Summary.join(" "),
        p2: p2Summary.join(" "),
        p3: p3Summary.join(" "),
        wrong: wrongList.length ? wrongList.join(", ") : "Không có câu sai",
      },
    };
  }

  async function postScoreToSheet(payload) {
    dom.syncStatusText.textContent = "Đang lưu điểm...";
    dom.syncStatusText.className = "sync-status";
    dom.retrySendBtn.classList.add("hidden");

    try {
      await fetch(SHEET_URL, {
        method: "POST",
        mode: "no-cors",
        headers: {
          "Content-Type": "text/plain;charset=utf-8",
        },
        body: JSON.stringify(payload),
      });
      dom.syncStatusText.textContent = "Đã ghi nhận kết quả!";
      dom.syncStatusText.className = "sync-status ok";
    } catch (_) {
      dom.syncStatusText.textContent =
        "Chưa thể gửi điểm lên Google Sheets (kiểm tra mạng hoặc dùng nút Sao chép báo cáo điểm).";
      dom.syncStatusText.className = "sync-status err";
      dom.retrySendBtn.classList.remove("hidden");
    }
  }

  function buildReportText(payload, examTitle, durationSec, reason) {
    return [
      `Họ và tên: ${payload.name}`,
      `Đề thi: ${examTitle} (${payload.exam})`,
      `Tổng điểm: ${formatScore(payload.totalScore)} / 10,00`,
      `- Phần I: ${formatScore(payload.part1Score)} / 4,50`,
      `- Phần II: ${formatScore(payload.part2Score)} / 4,00`,
      `- Phần III: ${formatScore(payload.part3Score)} / 1,50`,
      `Thời gian làm: ${formatDurationLabel(durationSec)}`,
      `Số lần rời màn hình: ${state.tabSwitchCount}/${MAX_VIOLATIONS}`,
      `Ghi chú: ${reason}`,
      `Chi tiết: ${payload.details}`,
    ].join("\n");
  }

  function renderReviewList() {
    const filter = state.reviewFilter;
    const filtered = state.reviewItems.filter((item) => {
      if (filter === "wrong") return item.status !== "correct";
      if (filter === "correct") return item.status === "correct";
      return true;
    });

    dom.reviewContainer.innerHTML = "";
    if (!filtered.length) {
      const empty = document.createElement("p");
      empty.className = "summary-meta";
      empty.textContent = "Không có câu hỏi nào trong mục lọc này.";
      dom.reviewContainer.appendChild(empty);
      return;
    }

    filtered.forEach((item) => {
      const card = document.createElement("article");
      card.className = `review-item is-${item.status}`;

      const head = document.createElement("div");
      head.className = "review-item-head";

      const title = document.createElement("span");
      title.className = "review-title";
      const partLabel = item.part === 1 ? "Phần I" : item.part === 2 ? "Phần II" : "Phần III";
      title.textContent = `${partLabel} · Câu ${item.q}`;

      const chip = document.createElement("span");
      if (item.status === "correct") {
        chip.className = "status-chip chip-correct";
        chip.textContent = `Đúng (+${formatScore(item.earned)}đ)`;
      } else if (item.status === "partial") {
        chip.className = "status-chip chip-partial";
        chip.textContent = `Đúng ${item.correctSubs}/4 ý (+${formatScore(item.earned)}đ)`;
      } else {
        chip.className = "status-chip chip-wrong";
        chip.textContent = `Sai (+0,00đ)`;
      }

      head.appendChild(title);
      head.appendChild(chip);
      card.appendChild(head);

      if (item.part === 2) {
        const subGrid = document.createElement("div");
        subGrid.className = "p2-review-grid";
        ["a", "b", "c", "d"].forEach((letter) => {
          const sub = item.subDetails[letter];
          const subBox = document.createElement("div");
          subBox.className = "p2-review-sub";

          const subHead = document.createElement("div");
          subHead.className = "p2-sub-head";
          const uLabel = sub.userAns === "Đ" ? "Đúng" : sub.userAns === "S" ? "Sai" : "Bỏ trống";
          const kLabel = sub.correctAns === "Đ" ? "Đúng" : "Sai";
          subHead.innerHTML = `<span>Ý ${letter}) — Chọn: <strong>${escapeHtml(uLabel)}</strong> · Đáp án: <strong>${escapeHtml(kLabel)}</strong></span><span style="color:${sub.ok ? "#15803d" : "#b91c1c"}">${sub.ok ? "Đúng" : "Sai"}</span>`;

          const subSol = document.createElement("div");
          subSol.textContent = sub.solution;

          subBox.appendChild(subHead);
          subBox.appendChild(subSol);
          subGrid.appendChild(subBox);
        });
        card.appendChild(subGrid);
      } else {
        const ansLine = document.createElement("div");
        ansLine.className = "review-answers";
        const userDisplay = item.userAns === "-" ? "(Bỏ trống)" : item.userAns;
        ansLine.innerHTML = `Bạn chọn: <strong>${escapeHtml(userDisplay)}</strong> · Đáp án đúng: <strong>${escapeHtml(item.correctAns)}</strong>`;
        card.appendChild(ansLine);

        const solBox = document.createElement("div");
        solBox.className = "review-solution";
        solBox.textContent = item.solution;
        card.appendChild(solBox);
      }

      if (item.ref) {
        const refEl = document.createElement("div");
        refEl.className = "review-ref";
        refEl.textContent = `Tham chiếu: ${item.ref}`;
        card.appendChild(refEl);
      }

      dom.reviewContainer.appendChild(card);
    });

    if (typeof window.renderMathInElement === "function") {
      try {
        window.renderMathInElement(dom.reviewContainer, {
          delimiters: [
            { left: "$$", right: "$$", display: true },
            { left: "$", right: "$", display: false },
          ],
          throwOnError: false,
        });
      } catch (_) {
        // Fallback giữ nguyên LaTeX text nếu KaTeX lỗi
      }
    }
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function submitExam({ reason = "Học sinh tự nộp bài", autoViolation = false } = {}) {
    if (state.isSubmitted) return;
    state.isSubmitted = true;
    state.isExamActive = false;
    stopTimer();

    dom.submitTopBtn.disabled = true;
    dom.submitBottomBtn.disabled = true;
    dom.submitTopBtn.textContent = "Đã nộp";
    dom.submitBottomBtn.textContent = "Đã nộp bài";
    dom.confirmModal.classList.add("hidden");
    dom.violationModal.classList.add("hidden");

    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }

    const examMeta = state.manifest.exams[state.currentExamId];
    const examKey = decodeExamPayload(examMeta.payload);
    const graded = gradeExam(examKey);

    const elapsedSec = Math.min(
      EXAM_DURATION_SEC,
      Math.max(1, Math.round((Date.now() - state.startTime) / 1000))
    );

    const noteText = autoViolation ? "Tự động nộp do vi phạm" : reason;
    const details = [
      `Thời gian: ${formatDurationLabel(elapsedSec)}`,
      `Vi phạm rời màn hình: ${state.tabSwitchCount}`,
      `Ghi chú: ${noteText}`,
      `PI: ${graded.summaryText.p1}`,
      `PII: ${graded.summaryText.p2}`,
      `PIII: ${graded.summaryText.p3}`,
      `Sai: ${graded.summaryText.wrong}`,
    ].join(" | ");

    const payload = {
      name: state.studentName,
      exam: state.currentExamId,
      totalScore: graded.totalScore,
      part1Score: graded.part1Score,
      part2Score: graded.part2Score,
      part3Score: graded.part3Score,
      details,
    };

    state.lastPayload = payload;
    state.lastReportText = buildReportText(payload, examMeta.title, elapsedSec, noteText);
    state.reviewItems = graded.reviewItems;
    state.reviewFilter = "all";

    clearDraft(state.currentExamId);

    dom.resultExamBadge.textContent = examMeta.title;
    dom.resultStudentTitle.textContent = `Thí sinh: ${state.studentName}`;
    dom.resultMetaLine.textContent = `Thời gian làm: ${formatDurationLabel(elapsedSec)} · Rời màn hình: ${state.tabSwitchCount}/${MAX_VIOLATIONS} · ${noteText}`;
    dom.totalScoreText.textContent = formatScore(graded.totalScore);
    dom.p1ScoreText.textContent = `${formatScore(graded.part1Score)} / 4,50`;
    dom.p2ScoreText.textContent = `${formatScore(graded.part2Score)} / 4,00`;
    dom.p3ScoreText.textContent = `${formatScore(graded.part3Score)} / 1,50`;

    dom.filterBtns.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.filter === "all");
    });

    dom.examScreen.classList.add("hidden");
    dom.resultScreen.classList.remove("hidden");
    window.scrollTo({ top: 0, behavior: "smooth" });

    renderReviewList();
    postScoreToSheet(payload);
  }

  function showConfirmSubmit() {
    if (!state.isExamActive || state.isSubmitted) return;
    const answered = countAnsweredQuestions();
    const missing = 28 - answered;
    dom.confirmMessage.textContent =
      missing > 0
        ? `Bạn đã trả lời ${answered}/28 câu (còn ${missing} câu chưa làm). Bạn có chắc chắn muốn nộp bài ngay bây giờ?`
        : "Bạn đã hoàn thành cả 28/28 câu hỏi. Bạn có chắc chắn muốn nộp bài ngay bây giờ?";
    dom.confirmModal.classList.remove("hidden");
  }

  function showToast(msg) {
    dom.toast.textContent = msg;
    dom.toast.classList.remove("hidden");
    window.setTimeout(() => {
      dom.toast.classList.add("hidden");
    }, 2600);
  }

  function bindEvents() {
    dom.studentNameInput.addEventListener("input", () => {
      if (dom.studentNameInput.value.trim()) {
        dom.nameError.classList.add("hidden");
      }
    });

    dom.startBtn.addEventListener("click", () => {
      const name = dom.studentNameInput.value.trim();
      if (!name) {
        dom.nameError.classList.remove("hidden");
        dom.studentNameInput.focus();
        return;
      }
      const existingDraft = readDraft(state.selectedExamId);
      beginExam(state.selectedExamId, name, existingDraft);
    });

    dom.clearDraftBtn.addEventListener("click", () => {
      clearDraft(state.selectedExamId);
      renderExamGrid();
      showToast("Đã xóa bản nháp của đề này.");
    });

    dom.tabBtns.forEach((btn) => {
      btn.addEventListener("click", () => switchMobileTab(btn.dataset.tab));
    });

    dom.fullscreenBtn.addEventListener("click", () => {
      tryRequestFullscreen();
    });

    dom.submitTopBtn.addEventListener("click", showConfirmSubmit);
    dom.submitBottomBtn.addEventListener("click", showConfirmSubmit);

    dom.confirmCancelBtn.addEventListener("click", () => {
      dom.confirmModal.classList.add("hidden");
    });

    dom.confirmSubmitBtn.addEventListener("click", () => {
      submitExam({ reason: "Học sinh nộp bài" });
    });

    dom.violationAckBtn.addEventListener("click", () => {
      dom.violationModal.classList.add("hidden");
      tryRequestFullscreen();
    });

    dom.retrySendBtn.addEventListener("click", () => {
      if (state.lastPayload) {
        postScoreToSheet(state.lastPayload);
      }
    });

    dom.copyReportBtn.addEventListener("click", async () => {
      if (!state.lastReportText) return;
      try {
        await navigator.clipboard.writeText(state.lastReportText);
        showToast("Đã sao chép báo cáo điểm!");
      } catch (_) {
        const ta = document.createElement("textarea");
        ta.value = state.lastReportText;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        showToast("Đã sao chép báo cáo điểm!");
      }
    });

    dom.newExamBtn.addEventListener("click", () => {
      dom.resultScreen.classList.add("hidden");
      dom.startScreen.classList.remove("hidden");
      dom.pdfFrame.src = "about:blank";
      state.currentExamId = null;
      state.isSubmitted = false;
      renderExamGrid();
    });

    dom.filterBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        state.reviewFilter = btn.dataset.filter;
        dom.filterBtns.forEach((b) => b.classList.toggle("active", b === btn));
        renderReviewList();
      });
    });

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("blur", handleWindowBlur);
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    document.addEventListener("contextmenu", handleContextMenu);
    document.addEventListener("copy", handleClipboardBlock);
    document.addEventListener("cut", handleClipboardBlock);
    document.addEventListener("paste", handleClipboardBlock);
    document.addEventListener("keydown", handleKeyDown);
  }

  async function init() {
    cacheDom();
    bindEvents();

    try {
      state.manifest = await loadManifest();
    } catch (err) {
      dom.examGrid.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
      dom.startBtn.disabled = true;
      return;
    }

    try {
      const savedName = localStorage.getItem(LAST_NAME_KEY);
      if (savedName) dom.studentNameInput.value = savedName;
    } catch (_) {
      // Ignore
    }

    let activeExamId = null;
    try {
      activeExamId = localStorage.getItem(ACTIVE_EXAM_KEY);
    } catch (_) {
      // Ignore
    }

    if (activeExamId && state.manifest.exams[activeExamId]) {
      const activeDraft = readDraft(activeExamId);
      if (activeDraft && activeDraft.name) {
        state.selectedExamId = activeExamId;
        renderExamGrid();
        beginExam(activeExamId, activeDraft.name, activeDraft);
        return;
      }
    }

    renderExamGrid();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
