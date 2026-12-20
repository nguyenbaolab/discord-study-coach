import { describe, expect, it } from "vitest";
import {
  classifyAnswer,
  classifyReset,
  RESET_DECLINED,
  renderResetConfirm,
  renderResetDone,
} from "../../src/logic/reset";

describe("classifyReset", () => {
  it.each([
    "reset",
    "Reset!",
    "reset đi",
    "reset hết",
    "reset tất cả đi nhé",
    "reset lại",
    "Tôi muốn reset",
    "bắt đầu lại",
    "bat dau lai",
    "Bắt đầu lại từ đầu",
    "làm lại từ đầu",
    "lam lai tu dau",
    "mình muốn làm lại hết",
    "start over",
    "Let's start over",
    "I want to start over please",
    "restart",
    "reset everything",
    "start from scratch",
  ])("treats %j as a clear reset", (text) => {
    expect(classifyReset(text)).toBe("clear");
  });

  it.each([
    "làm lại",
    "làm lại đi",
    "chắc làm lại đi",
    "xoá hết",
    "xoá sổ đi",
    "reset bài tập",
    "reset router",
    "reset the router",
    "reset?",
    "reset là gì",
    "I need to reset my sleep schedule",
    "bắt đầu lại bài 3",
  ])("asks before acting on %j", (text) => {
    expect(classifyReset(text)).toBe("ambiguous");
  });

  it.each([
    "",
    "xong rồi",
    "hôm nay học gì",
    "làm lại bài 3",
    "tôi phải làm lại bài toán này",
    "không reset",
    "đừng reset",
    "chưa muốn bắt đầu lại",
    "I don't want to start over",
    "thôi reset",
    "thoi reset",
    "thôi, bắt đầu lại làm gì",
    "never mind, reset",
    "don't reset",
    "cancel reset",
    "huỷ reset đi",
    "stop, start over",
    "đừng làm lại từ đầu",
    "ừ",
    "tối nay tôi làm lại bài thuyết trình của hôm trước rồi gửi cho cô giáo xem một lần nữa nhé",
    "reset " + "a ".repeat(20),
  ])("ignores %j", (text) => {
    expect(classifyReset(text)).toBe("none");
  });
});

describe("classifyAnswer", () => {
  it.each(["ừ", "Ừ.", "ừm", "có", "co", "ok", "OK!", "okay", "yes", "đồng ý", "xác nhận", "ừ reset đi", "ok làm đi", "vâng", "chắc chắn", "đúng rồi", "rồi", "được", "ừ rồi", "được rồi"])(
    "%j is a yes",
    (text) => {
      expect(classifyAnswer(text)).toBe("yes");
    },
  );

  it.each(["không", "khong", "ko", "thôi", "đừng", "huỷ", "no", "nope", "ừ thôi", "không, giữ lại", "ok không", "thôi reset", "never mind", "don't", "đừng reset", "cancel", "chưa"])(
    "%j is a no",
    (text) => {
      expect(classifyAnswer(text)).toBe("no");
    },
  );

  it.each(["hôm nay vẽ xong rồi", "", "làm", "đi", "ok vậy còn việc đọc sách thì sao hả bạn ơi nhỉ", "reset"])(
    "%j is neither",
    (text) => {
      expect(classifyAnswer(text)).toBe("other");
    },
  );
});

describe("reset replies", () => {
  it("states the count and asks for today's tasks", () => {
    expect(renderResetDone(4, false)).toBe("Đã xoá sổ 4 việc cũ. Hôm nay có việc gì?");
  });

  it("says so when nothing was open", () => {
    expect(renderResetDone(0, false)).toBe("Không có việc nào đang mở. Hôm nay có việc gì?");
  });

  it("does not push for work while paused", () => {
    expect(renderResetDone(2, true)).toBe("Đã xoá sổ 2 việc cũ. Có việc mới thì báo.");
    expect(renderResetDone(0, true)).toBe("Không có việc nào đang mở. Có việc mới thì báo.");
  });

  it("asks once and names what stays", () => {
    expect(renderResetConfirm(3)).toBe(
      'Xoá sổ 3 việc đang mở và làm lại từ đầu? Việc đã xong giữ nguyên. Trả lời "ừ" để xác nhận.',
    );
    expect(RESET_DECLINED).toBe("Giữ nguyên. Các việc vẫn đang mở.");
  });
});
