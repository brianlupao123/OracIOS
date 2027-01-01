import { isIsoDate } from "../modules/office-directory/model.js";

// Fleet records document dates, never a licence number or a document image.
export function passengerChecks(row, vehicle, form, today) {
  const day = (row.returnTrip?.pickupAt || row.pickupAt || "").slice(0,10);
  if (!isIsoDate(day) || !isIsoDate(today)) return null;
  const through = day > today ? day : today;
  const valid = value => isIsoDate(value) && value >= through;
  if (![vehicle?.vid_expiry_date, vehicle?.insurance_expiry_date, vehicle?.licence_expiry_date,
        form?.passengerCoverUntil, form?.driverLicenceUntil].every(valid)) return null;
  if (!Number.isSafeInteger(row.passengerCount) || row.passengerCount < 1 ||
      !Number.isSafeInteger(form?.passengerSeats) || form.passengerSeats < row.passengerCount ||
      form?.complianceConfirmed !== true) return null;
  return { passengerSeats:form.passengerSeats, passengerCoverUntil:form.passengerCoverUntil,
    driverLicenceUntil:form.driverLicenceUntil, complianceConfirmed:true };
}
