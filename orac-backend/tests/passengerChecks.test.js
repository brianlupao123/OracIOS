import test from "node:test";
import assert from "node:assert/strict";
import { passengerChecks } from "../src/services/passengerChecks.js";
const row={pickupAt:"2027-01-03T07:00:00+02:00",returnTrip:{pickupAt:"2027-01-04T16:00:00+02:00"},passengerCount:4};
const end="2027-01-04", start="2027-01-03";
const vehicle={vid_expiry_date:end,insurance_expiry_date:end,licence_expiry_date:end};
const form={passengerSeats:4,driverLicenceUntil:end,passengerCoverUntil:end,complianceConfirmed:true};
test("Fleet must confirm enough seats and all five dates through return and actual departure",()=>{
  assert.deepEqual(passengerChecks(row,vehicle,form,start),form);
  for (const key of Object.keys(vehicle)) assert.equal(passengerChecks(row,{...vehicle,[key]:start},form,start),null);
  for (const patch of [{passengerSeats:3},{passengerSeats:4.5},{driverLicenceUntil:start},{passengerCoverUntil:start},
    {complianceConfirmed:false},{driverLicenceUntil:"2027-02-31"}]) {
    assert.equal(passengerChecks(row,vehicle,{...form,...patch},start),null);
  }
  assert.equal(passengerChecks(row,vehicle,form,"2027-01-05"),null);
});
