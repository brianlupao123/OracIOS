import Button from "./ui/Button.jsx";
import Input from "./ui/Input.jsx";
import Field from "./ui/Field.jsx";
import Select from "./ui/Select.jsx";
import React, { useEffect, useId, useState } from "react";
import { request } from "../api/client.js";

const path = "/transport-requests";

function TripField({ name, label, type = "text", min, max, initial }) {
  const id = useId();
  return <Field id={id} label={label}><Input id={id} name={name} type={type} defaultValue={initial} required min={min} max={max} maxLength={160} /></Field>;
}

function SafetyFields({item}) {
  const prior = item.passengerChecks;
  return <fieldset className="grid gap-3 sm:grid-cols-3">
    <legend className="mb-2">Confirm cover through {(item.returnTrip?.pickupAt || item.pickupAt).slice(0,10)}</legend>
    <TripField name="passengerSeats" label="Seats excluding driver" type="number" min={item.passengerCount} initial={prior?.passengerSeats}/>
    <TripField name="passengerCoverUntil" label="Passenger cover expires" type="date" initial={prior?.passengerCoverUntil}/>
    <TripField name="driverLicenceUntil" label="Driver licence expires" type="date" initial={prior?.driverLicenceUntil}/>
    <label className="sm:col-span-3"><Input className="!h-4 !min-h-0 !w-4" name="confirmed" type="checkbox" required /> I checked driver authorisation, fitness, seats and passenger cover through the trip.</label>
  </fieldset>;
}
function checks(data) {
  return { passengerSeats:Number(data.get("passengerSeats")), passengerCoverUntil:data.get("passengerCoverUntil"),
    driverLicenceUntil:data.get("driverLicenceUntil"), complianceConfirmed:data.has("confirmed") };
}

export default function TransportRequestsPanel({ fleet = false, onDeparted }) {
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState(null);
  const [booking, setBooking] = useState(null);
  const [items, setItems] = useState([]);
  const [officeId, setOfficeId] = useState("");
  const [returnTrip, setReturnTrip] = useState(false);
  const prefix = useId();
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
        vehicleId: data.get("vehicleId"), driverId: data.get("driverId"), ...checks(data)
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
        transport_request_id: id, ...checks(data), departure_odometer_km: Number(data.get("odometer"))
      }) });
      setNotice("Departure recorded. Return here to record the final odometer.");
      await load();
      onDeparted?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  async function recordReturn(event, tripId) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("/fleet/dispatches/" + encodeURIComponent(tripId) + "/return", {
        method: "POST",
        body: JSON.stringify({ return_odometer_km: Number(data.get("returnOdometer")) })
      });
      setNotice("Return recorded.");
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
    <Button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>Staff transport</Button>
    {open && <>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {options && !office && <p>Your account has no department route for submitting transport.</p>}
      {office && <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
        <Field id={prefix + "-officeId"} label="Requesting department"><Select id={prefix + "-officeId"} name="officeId" value={officeId} onChange={event => setOfficeId(event.target.value)}>{options.offices.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</Select></Field>
        <Field id={prefix + "-chargeOfficeId"} label="Department to charge"><Select id={prefix + "-chargeOfficeId"} name="chargeOfficeId" key={officeId} required>{charges.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</Select></Field>
        <TripField name="purpose" label="Trip purpose" />
        <TripField name="passengerCount" label="Number of passengers" type="number" min="1" />
        <TripField name="pickupPoint" label="Pickup point" />
        <TripField name="pickupAt" label="Pickup date and time (Zimbabwe)" type="datetime-local" />
        <TripField name="dropOff" label="Drop-off point" />
        <label><Input className="!h-4 !min-h-0 !w-4" type="checkbox" checked={returnTrip} onChange={event => setReturnTrip(event.target.checked)} /> Return trip needed</label>
        {returnTrip && <>
          <TripField name="returnPickupPoint" label="Return pickup point" />
          <TripField name="returnPickupAt" label="Return pickup date and time (Zimbabwe)" type="datetime-local" />
          <TripField name="returnDropOff" label="Return drop-off point" />
        </>}
        <p>Submit at least 24 hours before pickup.</p>
        <Button type="submit" disabled={busy || !charges.length}>Submit transport request</Button>
      </form>}
      {items.map(item => <article key={item.id} className="space-y-2 border-t border-orac-border-default pt-3">
        <h3 className="font-semibold">{item.purpose}</h3>
        <p>{item.pickupPoint} to {item.dropOff} · {item.pickupAt.replace("T", " ").replace("+02:00", "")} · {item.passengerCount} passenger(s)</p>
        <p>{item.status}</p>
        {item.status === "Booking confirmed" && <p>Vehicle: {item.vehicleLabel} · Driver: {item.driverLabel}</p>}
        {fleet && item.canBook && booking && <form className="grid gap-2" onSubmit={event => book(event, item.id)}>
          <Field id={prefix + "-vehicleId" + item.id} label="Vehicle"><Select id={prefix + "-vehicleId" + item.id} name="vehicleId" required><option value="">Select vehicle</option>{booking.vehicles.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</Select></Field>
          <Field id={prefix + "-driverId" + item.id} label="Driver"><Select id={prefix + "-driverId" + item.id} name="driverId" required><option value="">Select driver</option>{booking.drivers.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</Select></Field>
          <SafetyFields item={item}/>
          <Button type="submit" disabled={busy}>Confirm booking</Button>
        </form>}
        {fleet && item.canDepart && <form className="grid gap-2" onSubmit={event => depart(event, item.id)}>
          <SafetyFields item={item}/>
          <Field id={prefix + "-odometer" + item.id} label="Departure odometer (km)"><Input id={prefix + "-odometer" + item.id} name="odometer" type="number" min="0" step="0.1" required /></Field>
          <Button type="submit" disabled={busy}>Record departure</Button>
        </form>}
        {fleet && item.canReturn && <form className="grid gap-2" onSubmit={event => recordReturn(event, item.tripId)}>
          <Field id={prefix + "-return-odometer" + item.id} label="Return odometer (km)">
            <Input id={prefix + "-return-odometer" + item.id} name="returnOdometer" type="number" min="0" step="0.1" required />
          </Field>
          <Button type="submit" disabled={busy}>Record return</Button>
        </form>}
        {item.status === "Returned" && <p>Distance travelled: {item.distanceKm} km</p>}
        {item.canApprove && <Button type="button" disabled={busy} onClick={() => approve(item.id)}>Approve transport</Button>}
      </article>)}
    </>}
  </section>;
}
