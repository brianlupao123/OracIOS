// Public surface for other lanes. Lane 02 (reminders) consumes readOfficeDirectory only.
// Free of Express/store imports so a pure job or test can use it.
export { readOfficeDirectory, isOfficeMember, currentMemberIds, employmentAllows } from "./directoryReader.js";
