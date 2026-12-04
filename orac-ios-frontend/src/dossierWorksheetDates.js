export function worksheetInDateRange(worksheet, from, to) {
  if (!from && !to) return true;
  const workDate = worksheet.work_date || worksheet.shift_date || worksheet.date;
  return Boolean(workDate && (!from || workDate >= from) && (!to || workDate <= to));
}
