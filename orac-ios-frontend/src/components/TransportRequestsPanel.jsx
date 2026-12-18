import React, { useEffect, useState } from "react";
import { request } from "../api/client.js";

const path = "/transport-requests";
const inputClass = "w-full rounded border border-orac-border-default bg-orac-surface p-2";
const buttonClass = "rounded border border-orac-blue px-3 py-2 text-orac-blue";

function TripField({ name, label, type = "text", min, max }) {
  return <label className="block">{label}<input className={inputClass} name={name} type={type} required min={min} max={max} maxLength={160} /></label>;
}

export default function TransportRequestsPanel({ fleet = false, onDeparted }) {
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState(null);
  const [booking, setBooking] = useState(null);
  const [items, setItems] = useState([]);
  const [officeId, setOfficeId] = useState("");
  const [returnTrip, setReturnTrip] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function load() {
    const [available, list] = await Promise.all([request(path + "/options"), request(path)]);
    setOptions(available);
    setItems(list);
    if (fleet) setBooking(await request(path + "/booking-options"));
    setOfficeId(current => available.offices.some(office => office.id === current) ? current : available.offices[0]?.id || "");
  }

  useEffect(() => {
    if (open) load().catch(err => setError(err.message));
  }, [open]);

  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    const { returnPickupAt, returnPickupPoint, returnDropOff, ...trip } = data;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(path, { method: "POST", body: JSON.stringify({
        ...trip,
        passengerCount: Number(trip.passengerCount),
        pickupAt: trip.pickupAt + "+02:00",
        returnTrip: returnTrip ? { pickupAt: returnPickupAt + "+02:00", pickupPoint: returnPickupPoint, dropOff: returnDropOff } : null
      }) });
      form.reset();
      setReturnTrip(false);
      setNotice("Transport request submitted.");
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function approve(id) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(path + "/" + encodeURIComponent(id) + "/approve", { method: "POST" });
      setNotice("Decision recorded.");
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function book(event, id) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(path + "/" + encodeURIComponent(id) + "/book", { method: "POST", body: JSON.stringify({
        vehicleId: data.get("vehicleId"), driverId: data.get("driverId"), complianceConfirmed: data.has("confirmed")
      }) });
      setNotice("Booking confirmed.");
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  async function depart(event, id) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("/fleet/dispatches", { method: "POST", body: JSON.stringify({
        transport_request_id: id, departure_odometer_km: Number(data.get("odometer"))
      }) });
      setNotice("Departure recorded. Use Fleet trips to record the return.");
      await load();
      onDeparted?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  const office = options?.offices.find(item => item.id === officeId);
  const charges = options?.chargeOffices.filter(item => office?.chargeOfficeIds.includes(item.id)) || [];
  return <section className="space-y-3 rounded border border-orac-border-default bg-orac-surface p-4">
    <button className={buttonClass} type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>Staff transport</button>
    {open && <>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {options && !office && <p>Your account has no department route for submitting transport.</p>}
      {office && <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
        <label>Requesting department<select className={inputClass} name="officeId" value={officeId} onChange={event => setOfficeId(event.target.value)}>{options.offices.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        <label>Department to charge<select className={inputClass} name="chargeOfficeId" key={officeId} required>{charges.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        <TripField name="purpose" label="Trip purpose" />
        <TripField name="passengerCount" label="Number of passengers" type="number" min="1" />
        <TripField name="pickupPoint" label="Pickup point" />
        <TripField name="pickupAt" label="Pickup date and time (Zimbabwe)" type="datetime-local" />
        <TripField name="dropOff" label="Drop-off point" />
        <label><input type="checkbox" checked={returnTrip} onChange={event => setReturnTrip(event.target.checked)} /> Return trip needed</label>
        {returnTrip && <>
          <TripField name="returnPickupPoint" label="Return pickup point" />
          <TripField name="returnPickupAt" label="Return pickup date and time (Zimbabwe)" type="datetime-local" />
          <TripField name="returnDropOff" label="Return drop-off point" />
        </>}
        <p>Submit at least 24 hours before pickup.</p>
        <button className={buttonClass} disabled={busy || !charges.length}>Submit transport request</button>
      </form>}
      {items.map(item => <article key={item.id} className="space-y-2 border-t border-orac-border-default pt-3">
        <h3 className="font-semibold">{item.purpose}</h3>
        <p>{item.pickupPoint} to {item.dropOff} · {item.pickupAt.replace("T", " ").replace("+02:00", "")} · {item.passengerCount} passenger(s)</p>
        <p>{item.status}</p>
        {item.status === "Booking confirmed" && <p>Vehicle: {item.vehicleLabel} · Driver: {item.driverLabel}</p>}
        {fleet && item.canBook && booking && <form className="grid gap-2" onSubmit={event => book(event, item.id)}>
          <label>Vehicle<select className={inputClass} name="vehicleId" required><option value="">Select vehicle</option>{booking.vehicles.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
          <label>Driver<select className={inputClass} name="driverId" required><option value="">Select driver</option>{booking.drivers.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
          <label><input name="confirmed" type="checkbox" required /> I checked driver licence and availability, seating, passenger cover and applicable vehicle fitness through the trip.</label>
          <button className={buttonClass} disabled={busy}>Confirm booking</button>
        </form>}
        {fleet && item.canDepart && <form className="grid gap-2" onSubmit={event => depart(event, item.id)}>
          <label>Departure odometer (km)<input className={inputClass} name="odometer" type="number" min="0" step="0.1" required /></label>
          <button className={buttonClass} disabled={busy}>Record departure</button>
        </form>}
        {item.status === "Returned" && <p>Distance travelled: {item.distanceKm} km</p>}
        {item.canApprove && <button className={buttonClass} type="button" disabled={busy} onClick={() => approve(item.id)}>Approve transport</button>}
      </article>)}
    </>}
  </section>;
}
