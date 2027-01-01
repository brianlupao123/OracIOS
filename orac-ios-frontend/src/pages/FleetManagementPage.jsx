import { useRegisterTab } from "../lib/useRegisterTab.js";
import { request } from "../api/client.js";
import TransportRequestsPanel from "../components/TransportRequestsPanel.jsx";
import React, { useEffect, useState } from "react";
import Field from "../components/ui/Field.jsx";
import Input from "../components/ui/Input.jsx";
import Select from "../components/ui/Select.jsx";
import SelectOrOther from "../components/ui/SelectOrOther.jsx";
import ErrorSummary from "../components/ui/ErrorSummary.jsx";
import { FLEET_FIELD_IDS, validateDispatchFields, validateFuelFields, validateVehicleFields, withoutProblems } from "../fleetFormModel.js";
import { fleet, documents } from "../api/client.js";
import RegisterTable from "../components/RegisterTable.jsx";
import Modal from "../components/Modal.jsx";
import PageHeaderBanner from "../components/PageHeaderBanner.jsx";
import TabNav from "../components/TabNav.jsx";
import { ErrorBanner, PageLoadingSkeleton } from "../components/PageStates.jsx";
import Button from "../components/ui/Button.jsx";
import Badge from "../components/ui/Badge.jsx";
import SectionTitle from "../components/ui/SectionTitle.jsx";

const TABS = [
  { id: "overview", label: "Overview & Telemetry" },
  { id: "vehicles", label: "Vehicles Registry" },
  { id: "dispatches", label: "Trips & Dispatches" },
  { id: "fuel", label: "Fuel & Odometer Logs" }
];

function formatCurrency(val) {
  const num = Number(val) || 0;
  return `USD $${num.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function FleetManagementPage({ user }) {
  const [activeTab, setActiveTab] = useRegisterTab(TABS);
  const [vehiclesUnavailable, setVehiclesUnavailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  const [summary, setSummary] = useState(null);
  const [vehicles, setVehicles] = useState([]);

  // Modals state
  const [vehicleModalOpen, setVehicleModalOpen] = useState(false);
  const [dispatchModalOpen, setDispatchModalOpen] = useState(false);
  const [returnModalOpen, setReturnModalOpen] = useState(false);
  const [fuelModalOpen, setFuelModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [downloadingDoc, setDownloadingDoc] = useState("");

  async function handleDownloadCompliancePdf() {
    setDownloadingDoc("fleet_compliance_report");
    setError("");
    try {
      await documents.fleetCompliancePdf();
    } catch (err) {
      setError(err.message);
    } finally {
      setDownloadingDoc("");
    }
  }

  // Batch 4.1: problems per dialog, shown in a linked summary inside that dialog (the page banner sits
  // behind an open dialog, so a refusal there was never seen). Keys: vehicle, dispatch, fuel.
  const [fleetProblems, setFleetProblems] = useState({ vehicle: [], dispatch: [], fuel: [] });
  const [fleetServerError, setFleetServerError] = useState({ vehicle: "", dispatch: "", fuel: "" });
  const FORM_KEY = { vehicleForm: "vehicle", dispatchForm: "dispatch", fuelForm: "fuel" };
  const fleetErr = (form, field) => fleetProblems[FORM_KEY[form]]?.find((x) => x.field === field)?.message;
  const clearFleet = (form, field) => setFleetProblems((all) => ({ ...all, [FORM_KEY[form]]: withoutProblems(all[FORM_KEY[form]], field) }));
  const resetFleet = (key) => { setFleetProblems((all) => ({ ...all, [key]: [] })); setFleetServerError((all) => ({ ...all, [key]: "" })); };
  // Validate one dialog; returns true when it may be sent.
  function checkFleet(key, problems) { setFleetProblems((all) => ({ ...all, [key]: problems })); setFleetServerError((all) => ({ ...all, [key]: "" })); return problems.length === 0; }

  // Forms
  const [vehicleForm, setVehicleForm] = useState({
    plate_number: "",
    make: "Toyota",
    model: "Hilux GD-6 4x4",
    year: 2023,
    vehicle_type: "4X4_FIELD_BAKKIE",
    current_odometer_km: 0,
    vid_certificate_number: "",
    vid_expiry_date: new Date(Date.now() + 180 * 86400000).toISOString().slice(0, 10),
    insurance_expiry_date: new Date(Date.now() + 180 * 86400000).toISOString().slice(0, 10)
  });

  const [dispatchForm, setDispatchForm] = useState({
    vehicle_id: "",
    dispatch_card_id: "",
    driver_id: user?.id || "u-tech",
    driver_name: user?.name || "Technician",
    destination: "Zimplats SMC Selous",
    purpose: "Conveyor belt cold splicing callout",
    departure_odometer_km: 0
  });

  const [returnForm, setReturnForm] = useState({
    dispatch_id: "",
    return_odometer_km: 0,
    return_notes: "Trip completed safely. No vehicle issues."
  });

  const [fuelForm, setFuelForm] = useState({
    vehicle_id: "",
    voucher_number: "",
    litres: 50,
    cost_usd: 80,
    odometer_km: 0
  });

  async function saveVehicleLicence(event, id) {
    event.preventDefault();
    setError("");
    try {
      const expiry = new FormData(event.currentTarget).get("licence");
      await request("/fleet/vehicles/" + encodeURIComponent(id) + "/licence", {
        method: "PATCH", body: JSON.stringify({ licence_expiry_date: expiry })
      });
      await loadAll();
    } catch (err) {
      setError(err.message);
    }
  }
  async function loadAll() {
    setLoading(true);
    setError("");
    try {
      const [sumRes, vehsRes] = await Promise.all([
        fleet.getSummary().catch(() => null),
        fleet.listVehicles().catch(() => null)
      ]);
      setSummary(sumRes);
      setVehiclesUnavailable(!Array.isArray(vehsRes));
      setVehicles(Array.isArray(vehsRes) ? vehsRes : []);
    } catch (err) {
      setError(err.message || "Failed to load fleet data");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleCreateVehicle(e) {
    e.preventDefault();
    if (!checkFleet("vehicle", validateVehicleFields(vehicleForm))) return;
    setSubmitting(true);
    setError("");
    try {
      await fleet.createVehicle(vehicleForm);
      setSuccessMsg("Vehicle registered in fleet registry.");
      setVehicleModalOpen(false);
      await loadAll();
    } catch (err) {
      setFleetServerError((all) => ({ ...all, vehicle: err.message })); // shown inside the dialog, values kept
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDispatchVehicle(e) {
    e.preventDefault();
    if (!checkFleet("dispatch", validateDispatchFields(dispatchForm))) return;
    setSubmitting(true);
    setError("");
    try {
      await fleet.dispatchVehicle(dispatchForm);
      setSuccessMsg("Vehicle dispatched for operational trip.");
      setDispatchModalOpen(false);
      await loadAll();
    } catch (err) {
      setFleetServerError((all) => ({ ...all, dispatch: err.message })); // shown inside the dialog, values kept
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReturnVehicle(e) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await fleet.returnVehicle(returnForm.dispatch_id, {
        return_odometer_km: Number(returnForm.return_odometer_km),
        return_notes: returnForm.return_notes
      });
      setSuccessMsg("Vehicle returned and odometer log updated.");
      setReturnModalOpen(false);
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLogFuel(e) {
    e.preventDefault();
    if (!checkFleet("fuel", validateFuelFields(fuelForm))) return;
    setSubmitting(true);
    setError("");
    try {
      await fleet.logFuel({
        ...fuelForm,
        litres: Number(fuelForm.litres),
        cost_usd: Number(fuelForm.cost_usd),
        odometer_km: Number(fuelForm.odometer_km)
      });
      setSuccessMsg("Fuel voucher and odometer logged successfully.");
      setFuelModalOpen(false);
      await loadAll();
    } catch (err) {
      setFleetServerError((all) => ({ ...all, fuel: err.message })); // shown inside the dialog, values kept
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) return <PageLoadingSkeleton />;

  return (
    <div className="space-y-6 p-6">
      <PageHeaderBanner
        title="Fleet Logistics & Mining Dispatch Subsystem"
        subtitle="Manage mining site service vehicles, driver assignments, fuel consumption vouchers, and VID Roadworthiness Expiry Locks (Sensitive Control S-12)."
      />

      {error && <ErrorBanner message={error} />}
      {successMsg && (
        <div className="p-4 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg flex justify-between items-center">
          <span>{successMsg}</span>
          <Button size="sm" variant="ghost" onClick={() => setSuccessMsg("")}>Dismiss</Button>
        </div>
      )}

      {(!summary || vehiclesUnavailable) && <div role="status" className="flex flex-wrap items-center gap-3 text-orac-warning-text">
        {!summary && <span>Fleet totals unavailable.</span>}
        {vehiclesUnavailable && <span>Vehicle list unavailable.</span>}
        <Button variant="secondary" onClick={loadAll}>Retry fleet data</Button>
      </div>}
      <TabNav tabs={TABS} activeId={activeTab} onChange={setActiveTab} />

      <div role="tabpanel" aria-labelledby={`tab-${activeTab}`} className="space-y-6">
        {/* TAB 1: OVERVIEW */}
        {activeTab === "overview" && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-6 gap-4">
              <div className="p-4 bg-white border border-gray-200 rounded-lg shadow-sm">
                <span className="text-xs font-semibold text-gray-500">Total Fleet Vehicles</span>
                <p className="text-2xl font-bold text-gray-900 mt-1">{summary?.total_vehicles ?? "—"}</p>
              </div>
              <div className="p-4 bg-white border border-gray-200 rounded-lg shadow-sm">
                <span className="text-xs font-semibold text-gray-500">Available Vehicles</span>
                <p className="text-2xl font-bold text-emerald-600 mt-1">{summary?.available_vehicles ?? "—"}</p>
              </div>
              <div className="p-4 bg-white border border-gray-200 rounded-lg shadow-sm">
                <span className="text-xs font-semibold text-gray-500">Currently Dispatched</span>
                <p className="text-2xl font-bold text-orac-blue mt-1">{summary?.dispatched_vehicles ?? "—"}</p>
              </div>
              <div className="p-4 bg-white border border-gray-200 rounded-lg shadow-sm">
                <span className="text-xs font-semibold text-gray-500">Grounded / Maintenance</span>
                <p className="text-2xl font-bold text-red-600 mt-1">{summary?.maintenance_vehicles ?? "—"}</p>
              </div>
              <div className="p-4 bg-white border border-gray-200 rounded-lg shadow-sm">
                <span className="text-xs font-semibold text-gray-500">Active Field Trips</span>
                <p className="text-2xl font-bold text-amber-600 mt-1">{summary?.active_trips ?? "—"}</p>
              </div>
              <div className="p-4 bg-white border border-gray-200 rounded-lg shadow-sm">
                <span className="text-xs font-semibold text-gray-500">Fuel Spend (USD)</span>
                <p className="text-2xl font-bold text-emerald-700 mt-1">{summary?.total_fuel_usd == null ? "—" : formatCurrency(summary.total_fuel_usd)}</p>
              </div>
            </div>

            <div className="p-6 bg-white border border-gray-200 rounded-lg shadow-sm space-y-4">
              <TransportRequestsPanel fleet onDeparted={loadAll} />
              <SectionTitle title="Fleet Quick Actions" />
              <div className="flex flex-wrap gap-3">
                <Button onClick={() => { resetFleet("vehicle"); setVehicleModalOpen(true); }}>+ Register New Vehicle</Button>
                <Button variant="secondary" onClick={() => { resetFleet("dispatch"); setDispatchModalOpen(true); }}>+ Dispatch Vehicle for Job</Button>
                <Button variant="secondary" onClick={() => { resetFleet("fuel"); setFuelModalOpen(true); }}>+ Log Fuel Voucher</Button>
                <Button variant="secondary" loading={downloadingDoc === "fleet_compliance_report"} onClick={handleDownloadCompliancePdf}>Fleet Compliance Report PDF</Button>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: VEHICLES REGISTRY */}
        {activeTab === "vehicles" && !vehiclesUnavailable && (
          <div className="space-y-4">
            <div className="flex justify-between items-center">
              <SectionTitle title="Vehicle Fleet Registry" />
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" loading={downloadingDoc === "fleet_compliance_report"} onClick={handleDownloadCompliancePdf}>Compliance Report PDF</Button>
                <Button onClick={() => { resetFleet("vehicle"); setVehicleModalOpen(true); }}>+ Register Vehicle</Button>
              </div>
            </div>

            <RegisterTable renderFromRow download="vehicles"
              data={vehicles}
              keyField="id"
              columns={[
                { key: "plate_number", title: "Plate Number" },
                { key: "vehicle", title: "Make & Model", render: (r) => `${r.make} ${r.model} (${r.year})` },
                { key: "vehicle_type", title: "Type", render: (r) => r.vehicle_type?.replace(/_/g, " ") },
                { key: "current_odometer_km", title: "Odometer", render: (r) => `${Number(r.current_odometer_km || 0).toLocaleString()} km` },
                { key: "status", title: "Status", render: (r) => (
                  <Badge variant={r.status === "AVAILABLE" ? "success" : r.status === "DISPATCHED" ? "warning" : "danger"}>
                    {r.status}
                  </Badge>
                )},
                { key: "vid_expiry_date", title: "VID Certificate Expiry", render: (r) => {
                  const isExpired = r.vid_expiry_date < new Date().toISOString().slice(0, 10);
                  return (
                    <span className={isExpired ? "text-red-700 font-bold" : "text-gray-700"}>
                      {r.vid_expiry_date} {isExpired ? "(EXPIRED - LOCKED)" : ""}
                    </span>
                  );
                }},
                { key: "insurance_expiry_date", title: "Insurance Expiry" },
                { key: "licence_expiry_date", title: "Vehicle Licence Expiry", download: vehicle => vehicle.licence_expiry_date || "Missing", render: vehicle =>
                  ["Admin", "Fleet & Facilities"].includes(user?.role)
                    ? <form onSubmit={event => saveVehicleLicence(event, vehicle.id)} className="flex flex-wrap items-center gap-2">
                        <input aria-label="Vehicle licence expiry" name="licence" type="date" defaultValue={vehicle.licence_expiry_date || ""} required />
                        <Button type="submit" size="sm" variant="secondary">Save expiry</Button>
                      </form>
                    : vehicle.licence_expiry_date || "Missing"
                }
              ]}
            />
          </div>
        )}

        {/* TAB 3: DISPATCHES */}
        {activeTab === "dispatches" && (
          <div className="space-y-4">
            <div className="flex justify-between items-center">
              <SectionTitle title="Vehicle Job Dispatches & Trips" />
              <Button onClick={() => { resetFleet("dispatch"); setDispatchModalOpen(true); }}>+ Dispatch Vehicle</Button>
            </div>
            <p className="text-sm text-gray-600">
              Trip logs link physical vehicles to ORAC dispatch cards, tracking departure and return odometer readings and driver accountability.
            </p>
          </div>
        )}

        {/* TAB 4: FUEL LOGS */}
        {activeTab === "fuel" && (
          <div className="space-y-4">
            <div className="flex justify-between items-center">
              <SectionTitle title="Fuel Consumption Vouchers" />
              <Button onClick={() => { resetFleet("fuel"); setFuelModalOpen(true); }}>+ Log Fuel Voucher</Button>
            </div>
            <p className="text-sm text-gray-600">
              Fuel vouchers are denominated strictly in USD with litrage and odometer checks to calculate fleet fuel efficiency (km/L).
            </p>
          </div>
        )}
      </div>

      {/* MODAL: REGISTER VEHICLE (wide enough that two-column labels stay on one line and the fields line up) */}
      <Modal isOpen={vehicleModalOpen} onClose={() => setVehicleModalOpen(false)} title="Register Fleet Vehicle" size="xl">
        <form noValidate onSubmit={handleCreateVehicle} className="space-y-4">
          <ErrorSummary problems={fleetProblems.vehicle} fieldIds={FLEET_FIELD_IDS.vehicle} serverError={fleetServerError.vehicle} />
          <Field id="fleet-plate-number" label="Plate Number" required summary error={fleetErr('vehicleForm', 'plate_number')}>
            <Input id="fleet-plate-number"
              onInput={() => clearFleet('vehicleForm', 'plate_number')}
              type="text"
              placeholder="e.g. AFG-4421"
              value={vehicleForm.plate_number}
              onChange={(e) => setVehicleForm({ ...vehicleForm, plate_number: e.target.value })}
            />
          </Field>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field id="fleet-make" label="Make" required summary error={fleetErr('vehicleForm', 'make')}>
              <Input id="fleet-make"
                onInput={() => clearFleet('vehicleForm', 'make')}
                type="text"
                value={vehicleForm.make}
                onChange={(e) => setVehicleForm({ ...vehicleForm, make: e.target.value })}
              />
            </Field>
            <Field id="fleet-model" label="Model" required summary error={fleetErr('vehicleForm', 'model')}>
              <Input id="fleet-model"
                onInput={() => clearFleet('vehicleForm', 'model')}
                type="text"
                value={vehicleForm.model}
                onChange={(e) => setVehicleForm({ ...vehicleForm, model: e.target.value })}
              />
            </Field>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field id="fleet-vehicle-type" label="Vehicle Type" summary error={fleetErr('vehicleForm', 'vehicle_type')}>
              <SelectOrOther id="fleet-vehicle-type" ariaLabel="Vehicle type"
                value={vehicleForm.vehicle_type}
                onChange={(value) => { clearFleet('vehicleForm', 'vehicle_type'); setVehicleForm({ ...vehicleForm, vehicle_type: value }); }}
                options={[
                  { value: "4X4_FIELD_BAKKIE", label: "4x4 Field Bakkie" },
                  { value: "HEAVY_HAULAGE_15T", label: "Heavy Haulage 15T" },
                  { value: "MOBILE_CRANE", label: "Mobile Splicing Crane" },
                  { value: "LIGHT_VEHICLE", label: "Light Vehicle" }
                ]}
                otherPlaceholder="e.g. Tipper truck" maxLength={60}
              />
            </Field>
            <Field id="fleet-current-odometer-km" label="Current Odometer (km)" required summary error={fleetErr('vehicleForm', 'current_odometer_km')}>
              <Input id="fleet-current-odometer-km"
                onInput={() => clearFleet('vehicleForm', 'current_odometer_km')}
                type="number"
                value={vehicleForm.current_odometer_km}
                onChange={(e) => setVehicleForm({ ...vehicleForm, current_odometer_km: Number(e.target.value) })}
              />
            </Field>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field id="fleet-vid-certificate-number" label="VID Certificate Number" required summary error={fleetErr('vehicleForm', 'vid_certificate_number')}>
              <Input id="fleet-vid-certificate-number"
                onInput={() => clearFleet('vehicleForm', 'vid_certificate_number')}
                type="text"
                placeholder="VID-2026-XXXX"
                value={vehicleForm.vid_certificate_number}
                onChange={(e) => setVehicleForm({ ...vehicleForm, vid_certificate_number: e.target.value })}
              />
            </Field>
            <Field id="fleet-vid-certificate-expiry-d" label="VID Certificate Expiry Date" required summary error={fleetErr('vehicleForm', 'vid_expiry_date')}>
              <Input id="fleet-vid-certificate-expiry-d"
                onInput={() => clearFleet('vehicleForm', 'vid_expiry_date')}
                type="date"
                value={vehicleForm.vid_expiry_date}
                onChange={(e) => setVehicleForm({ ...vehicleForm, vid_expiry_date: e.target.value })}
              />
            </Field>
          </div>

          <Field id="fleet-insurance-policy-expiry-" label="Insurance Policy Expiry Date" required summary error={fleetErr('vehicleForm', 'insurance_expiry_date')}>
            <Input id="fleet-insurance-policy-expiry-"
              onInput={() => clearFleet('vehicleForm', 'insurance_expiry_date')}
              type="date"
              value={vehicleForm.insurance_expiry_date}
              onChange={(e) => setVehicleForm({ ...vehicleForm, insurance_expiry_date: e.target.value })}
            />
          </Field>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setVehicleModalOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={submitting}>Register Vehicle</Button>
          </div>
        </form>
      </Modal>

      {/* MODAL: DISPATCH VEHICLE */}
      <Modal isOpen={dispatchModalOpen} onClose={() => setDispatchModalOpen(false)} title="Dispatch Vehicle for Site Job" size="xl">
        <form noValidate onSubmit={handleDispatchVehicle} className="space-y-4">
          <ErrorSummary problems={fleetProblems.dispatch} fieldIds={FLEET_FIELD_IDS.dispatch} serverError={fleetServerError.dispatch} />
          <Field id="fleet-select-available-vehicle" label="Select Available Vehicle" required summary error={fleetErr('dispatchForm', 'vehicle_id')}>
            <Select id="fleet-select-available-vehicle"
              onInput={() => clearFleet('dispatchForm', 'vehicle_id')}
              value={dispatchForm.vehicle_id}
              onChange={(e) => {
                const v = vehicles.find((item) => item.id === e.target.value);
                setDispatchForm({
                  ...dispatchForm,
                  vehicle_id: e.target.value,
                  departure_odometer_km: v?.current_odometer_km || 0
                });
              }}
            >
              <option value="">-- Choose Vehicle --</option>
              {vehicles.filter((v) => v.status === "AVAILABLE").map((v) => (
                <option key={v.id} value={v.id}>
                  {v.plate_number} — {v.make} {v.model} (VID exp: {v.vid_expiry_date})
                </option>
              ))}
            </Select>
          </Field>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field id="fleet-driver-name" label="Driver Name" required summary error={fleetErr('dispatchForm', 'driver_name')}>
              <Input id="fleet-driver-name"
                onInput={() => clearFleet('dispatchForm', 'driver_name')}
                type="text"
                value={dispatchForm.driver_name}
                onChange={(e) => setDispatchForm({ ...dispatchForm, driver_name: e.target.value })}
              />
            </Field>
            <Field id="fleet-departure-odometer-km" label="Departure Odometer (km)" required summary error={fleetErr('dispatchForm', 'departure_odometer_km')}>
              <Input id="fleet-departure-odometer-km"
                onInput={() => clearFleet('dispatchForm', 'departure_odometer_km')}
                type="number"
                value={dispatchForm.departure_odometer_km}
                onChange={(e) => setDispatchForm({ ...dispatchForm, departure_odometer_km: Number(e.target.value) })}
              />
            </Field>
          </div>

          <Field id="fleet-destination-mine-plant" label="Destination Mine / Plant" required summary error={fleetErr('dispatchForm', 'destination')}>
            <Input id="fleet-destination-mine-plant"
              onInput={() => clearFleet('dispatchForm', 'destination')}
              type="text"
              placeholder="e.g. Zimplats SMC Selous Concentrator"
              value={dispatchForm.destination}
              onChange={(e) => setDispatchForm({ ...dispatchForm, destination: e.target.value })}
            />
          </Field>

          <Field id="fleet-operational-purpose" label="Operational Purpose" required summary error={fleetErr('dispatchForm', 'purpose')}>
            <Input id="fleet-operational-purpose"
              onInput={() => clearFleet('dispatchForm', 'purpose')}
              type="text"
              placeholder="e.g. Emergency Conveyor Splice CV-04"
              value={dispatchForm.purpose}
              onChange={(e) => setDispatchForm({ ...dispatchForm, purpose: e.target.value })}
            />
          </Field>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setDispatchModalOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={submitting}>Dispatch Vehicle</Button>
          </div>
        </form>
      </Modal>

      {/* MODAL: LOG FUEL */}
      <Modal isOpen={fuelModalOpen} onClose={() => setFuelModalOpen(false)} title="Log Fuel Voucher">
        <form noValidate onSubmit={handleLogFuel} className="space-y-4">
          <ErrorSummary problems={fleetProblems.fuel} fieldIds={FLEET_FIELD_IDS.fuel} serverError={fleetServerError.fuel} />
          <Field id="fleet-select-vehicle" label="Select Vehicle" required summary error={fleetErr('fuelForm', 'vehicle_id')}>
            <Select id="fleet-select-vehicle"
              onInput={() => clearFleet('fuelForm', 'vehicle_id')}
              value={fuelForm.vehicle_id}
              onChange={(e) => {
                const v = vehicles.find((item) => item.id === e.target.value);
                setFuelForm({
                  ...fuelForm,
                  vehicle_id: e.target.value,
                  odometer_km: v?.current_odometer_km || 0
                });
              }}
            >
              <option value="">-- Choose Vehicle --</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>{v.plate_number} — {v.make} {v.model}</option>
              ))}
            </Select>
          </Field>

          <Field id="fleet-voucher-number" label="Voucher Number" required summary error={fleetErr('fuelForm', 'voucher_number')}>
            <Input id="fleet-voucher-number"
              onInput={() => clearFleet('fuelForm', 'voucher_number')}
              type="text"
              placeholder="e.g. PUMA-HRE-9901"
              value={fuelForm.voucher_number}
              onChange={(e) => setFuelForm({ ...fuelForm, voucher_number: e.target.value })}
            />
          </Field>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field id="fleet-litres" label="Litres" required summary error={fleetErr('fuelForm', 'litres')}>
              <Input id="fleet-litres"
                onInput={() => clearFleet('fuelForm', 'litres')}
                type="number"
                step="0.1"
                value={fuelForm.litres}
                onChange={(e) => setFuelForm({ ...fuelForm, litres: Number(e.target.value) })}
              />
            </Field>
            <Field id="fleet-total-cost-usd" label="Total Cost (USD)" required summary error={fleetErr('fuelForm', 'cost_usd')}>
              <Input id="fleet-total-cost-usd"
                onInput={() => clearFleet('fuelForm', 'cost_usd')}
                type="number"
                step="0.01"
                value={fuelForm.cost_usd}
                onChange={(e) => setFuelForm({ ...fuelForm, cost_usd: Number(e.target.value) })}
              />
            </Field>
          </div>

          <Field id="fleet-current-odometer-km-2" label="Current Odometer (km)" required summary error={fleetErr('fuelForm', 'odometer_km')}>
            <Input id="fleet-current-odometer-km-2"
              onInput={() => clearFleet('fuelForm', 'odometer_km')}
              type="number"
              value={fuelForm.odometer_km}
              onChange={(e) => setFuelForm({ ...fuelForm, odometer_km: Number(e.target.value) })}
            />
          </Field>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setFuelModalOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={submitting}>Save Fuel Log</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
