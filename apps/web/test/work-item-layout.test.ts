import { expect, test } from "bun:test";
import { defaultParams, groupItems, moveProperty, parseLayoutParams, serializeLayoutParams } from "../src/work-item-layout";

test("filters, grouping, sort and layout round-trip through the URL", () => {
  const params = { ...defaultParams, layout: "board" as const, group: "priority" as const, q: "priority = urgent", sort: "title" as const, dir: "desc" as const };
  const search = serializeLayoutParams(params);
  expect(search).toBe("?layout=board&group=priority&sort=title&dir=desc&q=priority+%3D+urgent");
  expect(parseLayoutParams(search)).toEqual(params);
});

test("defaults leave the URL clean and unknown values fall back", () => {
  expect(serializeLayoutParams(defaultParams)).toBe("");
  expect(parseLayoutParams("?group=banana&sort=nope&layout=x&dir=up")).toEqual(defaultParams);
});

test("new Group-by values round-trip through URLs while existing settings keep their spelling", () => {
  const params = { ...defaultParams, group: "dueDate" as const };
  expect(serializeLayoutParams(params)).toBe("?group=dueDate");
  expect(parseLayoutParams("?group=dueDate")).toEqual(params);
  expect(parseLayoutParams("?group=assignee").group).toBe("assignee");
});

test("Sub-group round-trips through URLs, defaults to none, and cannot duplicate Group-by", () => {
  const params = { ...defaultParams, layout: "board" as const, group: "state" as const, subGroup: "assignee" as const };
  expect(serializeLayoutParams(params)).toBe("?layout=board&subgroup=assignee");
  expect(parseLayoutParams("?layout=board&group=state&subgroup=assignee")).toEqual(params);
  expect(parseLayoutParams("?group=state&subgroup=state").subGroup).toBe("none");
  expect(parseLayoutParams("?subgroup=bogus").subGroup).toBe("none");
  expect(serializeLayoutParams(defaultParams)).toBe("");
});

test("grouping by assignee lists a multi-assignee item under each and unassigned last", () => {
  const items = [
    { id: "1", stateId: "a", priority: "low", assigneeIds: ["u1", "u2"] },
    { id: "2", stateId: "b", priority: "low", assigneeIds: [] },
  ];
  const groups = groupItems(items, "assignee", ["a", "b"]);
  expect(groups.map((group) => [group.key, group.items.map((item) => item.id)])).toEqual([["u1", ["1"]], ["u2", ["1"]], ["none", ["2"]]]);
  expect(groupItems(items, "state", ["a", "b", "c"]).map((group) => group.items.length)).toEqual([1, 1, 0]);
});

test("grouping by label and module lists multi-valued items in every group and empty items under none", () => {
  const items = [
    { id: "1", stateId: "a", priority: "low", assigneeIds: [], labelIds: ["l1", "l2"], moduleIds: ["m1", "m2"] },
    { id: "2", stateId: "a", priority: "low", assigneeIds: [], labelIds: [], moduleIds: [] },
  ];
  expect(groupItems(items, "label", ["a"]).map((group) => [group.key, group.items.map((item) => item.id)])).toEqual([["l1", ["1"]], ["l2", ["1"]], ["none", ["2"]]]);
  expect(groupItems(items, "module", ["a"]).map((group) => [group.key, group.items.map((item) => item.id)])).toEqual([["m1", ["1"]], ["m2", ["1"]], ["none", ["2"]]]);
});

test("grouping by cycle, creator, and due date uses named groups and fixed local date buckets", () => {
  const items = [
    { id: "overdue", stateId: "a", priority: "low", assigneeIds: [], cycleId: "c1", creatorId: "u1", dueDate: "2026-10-31" },
    { id: "today", stateId: "a", priority: "low", assigneeIds: [], cycleId: null, creatorId: "u1", dueDate: "2026-11-02" },
    { id: "week", stateId: "a", priority: "low", assigneeIds: [], cycleId: null, creatorId: "u2", dueDate: "2026-11-08" },
    { id: "next", stateId: "a", priority: "low", assigneeIds: [], cycleId: null, creatorId: "u2", dueDate: "2026-11-09" },
    { id: "later", stateId: "a", priority: "low", assigneeIds: [], cycleId: null, creatorId: "u2", dueDate: "2026-11-16" },
    { id: "none", stateId: "a", priority: "low", assigneeIds: [], cycleId: null, creatorId: null, dueDate: null },
  ];
  expect(groupItems(items, "cycle", ["a"]).map((group) => group.key)).toEqual(["c1", "none"]);
  expect(groupItems(items, "creator", ["a"]).map((group) => group.key)).toEqual(["u1", "u2", "none"]);
  expect(groupItems(items, "dueDate", ["a"], new Date(2026, 10, 2), "monday").map((group) => [group.key, group.items.map((item) => item.id)])).toEqual([
    ["overdue", ["overdue"]], ["today", ["today"]], ["thisWeek", ["week"]], ["nextWeek", ["next"]], ["later", ["later"]], ["noDueDate", ["none"]],
  ]);
});

test("the filter query round-trips through the URL and stays out of the plain URL", () => {
  const params = { ...defaultParams, q: 'priority = high AND title ~ "a&b"' };
  expect(parseLayoutParams(serializeLayoutParams(params))).toEqual(params);
  expect(serializeLayoutParams(defaultParams)).toBe("");
});

test("visible properties round-trip through the URL; the default set keeps the URL clean", () => {
  const params = { ...defaultParams, props: ["id", "state", "dates"] as typeof defaultParams.props };
  expect(serializeLayoutParams(params)).toBe("?props=id%2Cstate%2Cdates");
  expect(parseLayoutParams("?props=id,state,dates,bogus")).toEqual(params);
  expect(parseLayoutParams("?props=").props).toEqual([]);
  expect(serializeLayoutParams({ ...defaultParams, props: [] })).toBe("?props=");
});

test("spreadsheet layout and column order round-trip through the URL", () => {
  const params = { ...defaultParams, layout: "spreadsheet" as const, props: ["dates", "id", "state"] as typeof defaultParams.props };
  const query = serializeLayoutParams(params);
  expect(query).toBe("?layout=spreadsheet&props=dates%2Cid%2Cstate");
  expect(parseLayoutParams(query)).toEqual(params);
  expect(parseLayoutParams("?props=state,state,id").props).toEqual(["state", "id"]);
});

test("moveProperty swaps neighbours and stops at the ends", () => {
  expect(moveProperty(["id", "state", "dates"], "dates", -1)).toEqual(["id", "dates", "state"]);
  expect(moveProperty(["id", "state"], "id", -1)).toEqual(["id", "state"]);
  expect(moveProperty(["id", "state"], "state", 1)).toEqual(["id", "state"]);
});

test("calendar placement fills a Sunday-first month grid and keeps undated work items aside", async () => {
  const { calendarPlacement } = await import("../src/work-item-layout");
  const items = [
    { id: "first", dueDate: "2026-11-01" },
    { id: "inside", dueDate: "2026-11-18" },
    { id: "outside", dueDate: "2026-12-01" },
    { id: "start-only", startDate: "2026-11-20", dueDate: null },
    { id: "undated", dueDate: null },
  ];
  const placement = calendarPlacement(items, new Date(2026, 10, 1));
  expect(placement.days[0]?.date).toBe("2026-11-01");
  expect(placement.days).toHaveLength(42);
  expect(placement.days.find((day) => day.date === "2026-11-01")?.items.map((item) => item.id)).toEqual(["first"]);
  expect(placement.days.find((day) => day.date === "2026-11-18")?.items.map((item) => item.id)).toEqual(["inside"]);
  expect(placement.days.find((day) => day.date === "2026-11-20")?.items.map((item) => item.id)).toEqual(["start-only"]);
  expect(placement.undated.map((item) => item.id)).toEqual(["undated"]);
});

test("Gantt placement keeps bars whole across month borders and moves only px per day with zoom", async () => {
  const { ganttPlacement, ganttPxPerDay } = await import("../src/work-item-layout");
  const items = [
    { id: "span", startDate: "2026-11-02", dueDate: "2026-11-04" },
    { id: "crossing", startDate: "2026-11-28", dueDate: "2026-12-03" },
    { id: "one-day", startDate: null, dueDate: "2026-11-05" },
    { id: "start-only", startDate: "2026-11-06", dueDate: null },
    { id: "undated", startDate: null, dueDate: null },
  ];
  const today = new Date(2026, 10, 4);
  const month = ganttPlacement(items, today, "month", today);
  const at = (date: string) => month.days.indexOf(date);
  expect(month.bars.map(({ item, left, width }) => [item.id, left - at("2026-11-01"), width])).toEqual([
    ["span", 1, 3], ["crossing", 27, 6], ["one-day", 4, 1], ["start-only", 5, 1],
  ]);
  expect(month.bars.every((bar) => !bar.clippedStart && !bar.clippedEnd)).toBe(true);
  expect(month.undated.map((item) => item.id)).toEqual(["undated"]);
  // The axis reaches two years either side of the anchor.
  expect(month.days).toContain("2024-11-04");
  expect(month.days).toContain("2028-11-04");
  expect(month.days[0]).toBe("2024-10-01");
  expect(month.start).toBe("2024-10-01");
  expect(new Set(month.days).size).toBe(month.days.length);
  // Zoom changes px per day and nothing else.
  for (const zoom of ["week", "quarter"] as const) {
    const other = ganttPlacement(items, today, zoom, today);
    expect(other.pxPerDay).toBe(ganttPxPerDay[zoom]);
    expect(other.days).toEqual(month.days);
    expect(other.bars.map(({ item, left, width }) => [item.id, left, width])).toEqual(month.bars.map(({ item, left, width }) => [item.id, left, width]));
  }
  expect(ganttPxPerDay.week).toBeGreaterThan(ganttPxPerDay.month);
  expect(ganttPxPerDay.month).toBeGreaterThan(ganttPxPerDay.quarter);
});

test("Gantt placement finds today by its real date, groups days into months and cuts a bar only at the axis end", async () => {
  const { ganttPlacement } = await import("../src/work-item-layout");
  const anchor = new Date(2026, 11, 1);
  const placement = ganttPlacement([], anchor, "month", new Date(2026, 10, 4));
  expect(placement.days[placement.today]).toBe("2026-11-04");
  expect(placement.months[0]).toMatchObject({ year: 2024, month: 10, from: 0, days: 30 });
  expect(placement.months.reduce((sum, entry) => sum + entry.days, 0)).toBe(placement.days.length);
  const november = placement.months.find((entry) => entry.year === 2026 && entry.month === 10)!;
  expect(placement.days[november.from]).toBe("2026-11-01");
  expect(november.days).toBe(30);
  expect(ganttPlacement([], anchor, "month", new Date(2030, 0, 1)).today).toBeGreaterThanOrEqual(placement.days.length);
  const edge = ganttPlacement([{ startDate: "2020-01-01", dueDate: "2021-01-05" }, { startDate: "2028-12-30", dueDate: "2031-01-01" }, { startDate: "2019-01-01", dueDate: "2019-02-01" }], anchor, "month", anchor, "sunday", 2);
  // A two-month buffer around December 2026 runs from 1 October 2026 to 28 February 2027; items wholly outside it are left out.
  expect(edge.days).toHaveLength(151);
  expect(edge.bars).toHaveLength(0);
});

test("Gantt placement marks a bar that leaves the axis and starts weeks on the chosen day", async () => {
  const { ganttPlacement } = await import("../src/work-item-layout");
  const anchor = new Date(2026, 10, 4);
  const items = [{ startDate: "2020-01-01", dueDate: "2026-11-02" }, { startDate: "2026-11-02", dueDate: "2040-01-01" }];
  const placement = ganttPlacement(items, anchor, "quarter", anchor);
  expect(placement.bars.map((bar) => [bar.clippedStart, bar.clippedEnd])).toEqual([[true, false], [false, true]]);
  expect(placement.bars[0]!.left).toBe(0);
  expect(placement.bars[1]!.left + placement.bars[1]!.width).toBe(placement.days.length);
  const weekdays = (weekStart: "sunday" | "monday") => ganttPlacement([], anchor, "quarter", anchor, weekStart).weekStarts.map((index) => new Date(`${placement.days[index]}T12:00:00`).getDay());
  expect(new Set(weekdays("sunday"))).toEqual(new Set([0]));
  expect(new Set(weekdays("monday"))).toEqual(new Set([1]));
  expect(ganttPlacement([], anchor, "quarter", anchor, "monday").weekStarts[0]).toBeLessThan(7);
});

test("effectiveSubGroup drops a Sub-group that repeats the Group-by in use", async () => {
  const { effectiveSubGroup } = await import("../src/work-item-layout");
  expect(effectiveSubGroup("state", "state")).toBe("none");
  expect(effectiveSubGroup("state", "assignee")).toBe("assignee");
  expect(effectiveSubGroup("none", "none")).toBe("none");
});

test("completeGroups adds empty groups for wanted keys and keeps none last", async () => {
  const { completeGroups } = await import("../src/work-item-layout");
  const groups = [{ key: "b", items: [1] }, { key: "x", items: [2] }, { key: "none", items: [3] }];
  expect(completeGroups(groups, ["a", "b"]).map((group) => [group.key, group.items.length])).toEqual([["a", 0], ["b", 1], ["x", 1], ["none", 1]]);
  expect(completeGroups(groups, [])).toBe(groups);
});
