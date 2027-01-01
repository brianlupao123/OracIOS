import { passengerChecks } from "../../../services/passengerChecks.js";
import { staffCardDay } from "../../../staffCardAssets.js";
import { isIsoDate } from "../../office-directory/model.js";
import {
  CreateVehicleSchema,
  DispatchVehicleSchema,
  ReturnVehicleSchema,
  LogFuelSchema
} from "../../../schemas.js";

function resolveActor(req) {
  if (!req.user?.id) return null;
  return (req.db?.users || []).find((user) => user.id === req.user.id) || null;
}

function checkPermission(actor, allowedRoles = ["Admin", "Management", "Operations", "Supervisor", "Fleet & Facilities"]) {
  if (!actor) {
    const err = new Error("Unauthorized. Authentication required.");
    err.statusCode = 401;
    throw err;
  }
  if (!allowedRoles.includes(actor.role)) {
    const err = new Error(`Forbidden: role '${actor?.role}' lacks permission`);
    err.statusCode = 403;
    throw err;
  }
}

export const createVehicle = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Management", "Operations", "Fleet & Facilities"]);

    const parseResult = CreateVehicleSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        message: parseResult.error.issues[0]?.message || "Invalid vehicle data",
        errors: parseResult.error.issues
      });
    }

    const val = parseResult.data;
    req.db.vehicles = req.db.vehicles || [];

    const existing = req.db.vehicles.find((v) => v.plate_number.toUpperCase() === val.plate_number.toUpperCase());
    if (existing) {
      return res.status(409).json({ success: false, message: `Vehicle with plate '${val.plate_number}' already registered` });
    }

    const vehicleId = req.store.id("veh");
    const vehicle = {
      id: vehicleId,
      plate_number: val.plate_number.toUpperCase(),
      make: val.make,
      model: val.model,
      year: val.year,
      vehicle_type: val.vehicle_type,
      current_odometer_km: Number(val.current_odometer_km) || 0.0,
      vid_certificate_number: val.vid_certificate_number,
      vid_expiry_date: val.vid_expiry_date,
      insurance_expiry_date: val.insurance_expiry_date,
      status: "AVAILABLE",
      created_at: new Date().toISOString()
    };

    req.db.vehicles.push(vehicle);
    req.store.audit(req.db, actor, "vehicle", vehicle.id, "VEHICLE_REGISTERED", null, vehicle);

    return res.status(201).json({ success: true, data: vehicle });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const listVehicles = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Management", "Operations", "Supervisor", "Finance", "Technician", "Fleet & Facilities"]);
    req.db.vehicles = req.db.vehicles || [];
    return res.json({ success: true, data: req.db.vehicles });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// ── S-12 Sensitive Control: Vehicle VID Roadworthiness Expiry Gate ────────────

export const dispatchVehicle = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Management", "Operations", "Supervisor", "Fleet & Facilities"]);

    const requestId = req.body?.transport_request_id;
    let booking = null;
    if (requestId !== undefined) {
      checkPermission(actor, ["Fleet & Facilities"]);
      booking = (req.db.transport_requests || []).find(row => row.id === requestId && row.status === "Booking confirmed");
      if (!booking) return res.status(409).json({ success: false, message: "A confirmed staff transport booking is required." });
      if (Date.now() < Date.parse(booking.pickupAt)) {
        return res.status(409).json({ success: false, message: "Departure can be recorded from the booked pickup time." });
      }
      if (!(req.db.users || []).some(user => user.id === booking.driverId && user.is_active === true)) {
        return res.status(409).json({ success: false, message: "The booked driver is unavailable." });
      }
    }
    const input = booking ? {
      vehicle_id: booking.vehicleId,
      driver_id: booking.driverId,
      driver_name: booking.driverLabel,
      destination: booking.dropOff,
      purpose: booking.purpose,
      departure_odometer_km: req.body.departure_odometer_km
    } : req.body;
    const parseResult = DispatchVehicleSchema.safeParse(input);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        message: parseResult.error.issues[0]?.message || "Invalid dispatch data",
        errors: parseResult.error.issues
      });
    }

    const val = parseResult.data;
    req.db.vehicles = req.db.vehicles || [];
    req.db.vehicle_dispatches = req.db.vehicle_dispatches || [];

    const vehicle = req.db.vehicles.find((v) => v.id === val.vehicle_id);
    if (!vehicle) {
      return res.status(404).json({ success: false, message: "Vehicle not found" });
    }

    // S-12 Hard Stop: Check VID Roadworthiness Certificate Expiry
    const today = staffCardDay();
    if (!isIsoDate(vehicle.vid_expiry_date) || vehicle.vid_expiry_date < today) {
      return res.status(403).json({
        success: false,
        code: "VID_EXPIRED_LOCK",
        message: `Vehicle dispatch blocked: VID roadworthiness certificate expired on ${vehicle.vid_expiry_date}. Vehicle is grounded until re-inspected by VID.`
      });
    }

    // Check Insurance Expiry
    if (!isIsoDate(vehicle.insurance_expiry_date) || vehicle.insurance_expiry_date < today) {
      return res.status(403).json({
        success: false,
        code: "INSURANCE_EXPIRED_LOCK",
        message: `Vehicle dispatch blocked: Insurance policy expired on ${vehicle.insurance_expiry_date}.`
      });
    }

    if (vehicle.status !== "AVAILABLE") {
      return res.status(409).json({
        success: false,
        message: `Cannot dispatch vehicle in status '${vehicle.status}'`
      });
    }

    if (val.departure_odometer_km < Number(vehicle.current_odometer_km || 0)) {
      return res.status(400).json({ success: false, message: "Departure odometer cannot be below the vehicle's current reading." });
    }
    const todayLocal = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Harare", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const reserved = (req.db.transport_requests || []).some(row =>
      row.id !== booking?.id && row.status === "Booking confirmed" &&
      (row.vehicleId === vehicle.id || row.driverId === val.driver_id) &&
      row.pickupAt.slice(0,10) <= todayLocal &&
      (row.returnTrip?.pickupAt || row.pickupAt).slice(0,10) >= todayLocal);
    if (req.db.vehicle_dispatches.some(trip => trip.driver_id === val.driver_id && trip.status === "ACTIVE")) {
      return res.status(409).json({ success: false, message: "The booked driver already has an active trip." });
    }
    if (reserved) return res.status(409).json({ success: false, message: "This vehicle or driver is reserved for another staff trip today." });
    if (vehicle.licence_expiry_date && (!isIsoDate(vehicle.licence_expiry_date) || vehicle.licence_expiry_date < today)) {
      return res.status(409).json({ success:false, message:"Update the vehicle licence before departure." });
    }
    if (booking) {
      const checks = passengerChecks(booking, vehicle, req.body, today);
      if (!checks) return res.status(409).json({success:false,message:"Check the seats and document dates through the return trip, then confirm driver authorisation."});
      booking.passengerChecks = checks;
      booking.complianceCheckedAt = new Date().toISOString();
    }
    const tripId = req.store.id("trip");
    const tripNumber = `TRIP-${Date.now().toString().slice(-6)}`;

    const dispatch = {
      id: tripId,
      trip_number: tripNumber,
      ...(booking ? { transport_request_id: booking.id } : {}),
      vehicle_id: vehicle.id,
      plate_number: vehicle.plate_number,
      dispatch_card_id: val.dispatch_card_id || null,
      driver_id: val.driver_id,
      driver_name: val.driver_name,
      destination: val.destination,
      purpose: val.purpose,
      departure_odometer_km: Number(val.departure_odometer_km),
      return_odometer_km: null,
      status: "ACTIVE",
      departed_at: new Date().toISOString(),
      returned_at: null
    };

    vehicle.status = "DISPATCHED";
    vehicle.current_odometer_km = Number(val.departure_odometer_km);

    req.db.vehicle_dispatches.push(dispatch);
    if (booking) Object.assign(booking, { status: "Departed", tripId: dispatch.id });
    req.store.audit(req.db, actor, "vehicle_dispatch", dispatch.id, "VEHICLE_DISPATCHED", null, dispatch);

    return res.status(201).json({ success: true, data: dispatch });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const returnVehicle = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Management", "Operations", "Supervisor", "Fleet & Facilities"]);

    const { id } = req.params; // dispatch trip ID
    const parseResult = ReturnVehicleSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        message: parseResult.error.issues[0]?.message || "Invalid return data",
        errors: parseResult.error.issues
      });
    }

    const val = parseResult.data;
    req.db.vehicle_dispatches = req.db.vehicle_dispatches || [];
    req.db.vehicles = req.db.vehicles || [];

    const trip = req.db.vehicle_dispatches.find((t) => t.id === id);
    if (!trip) {
      return res.status(404).json({ success: false, message: "Vehicle trip record not found" });
    }

    if (trip.transport_request_id) checkPermission(actor, ["Fleet & Facilities"]);

    if (trip.status !== "ACTIVE") {
      return res.status(409).json({ success: false, message: `Trip is already in status '${trip.status}'` });
    }

    if (val.return_odometer_km < trip.departure_odometer_km) {
      return res.status(400).json({
        success: false,
        message: `Return odometer (${val.return_odometer_km} km) cannot be less than departure odometer (${trip.departure_odometer_km} km)`
      });
    }

    const vehicle = req.db.vehicles.find((v) => v.id === trip.vehicle_id);
    if (vehicle) {
      vehicle.status = "AVAILABLE";
      vehicle.current_odometer_km = Number(val.return_odometer_km);
    }

    trip.status = "COMPLETED";
    trip.return_odometer_km = Number(val.return_odometer_km);
    trip.return_notes = val.return_notes || null;
    trip.distance_travelled_km = Number((val.return_odometer_km - trip.departure_odometer_km).toFixed(1));
    trip.returned_at = new Date().toISOString();

    const booking = (req.db.transport_requests || []).find(row =>
      row.id === trip.transport_request_id && row.tripId === trip.id && row.status === "Departed");
    if (booking) Object.assign(booking, { status: "Returned", returnedAt: trip.returned_at, distanceKm: trip.distance_travelled_km });
    req.store.audit(req.db, actor, "vehicle_dispatch", trip.id, "VEHICLE_RETURNED", null, trip);

    return res.json({ success: true, data: trip });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const logFuel = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Management", "Operations", "Supervisor", "Finance", "Fleet & Facilities"]);

    const parseResult = LogFuelSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        message: parseResult.error.issues[0]?.message || "Invalid fuel log data",
        errors: parseResult.error.issues
      });
    }

    const val = parseResult.data;
    req.db.vehicles = req.db.vehicles || [];
    req.db.vehicle_fuel_logs = req.db.vehicle_fuel_logs || [];

    const vehicle = req.db.vehicles.find((v) => v.id === val.vehicle_id);
    if (!vehicle) {
      return res.status(404).json({ success: false, message: "Vehicle not found" });
    }

    const logId = req.store.id("fuel");
    const fuelLog = {
      id: logId,
      vehicle_id: vehicle.id,
      plate_number: vehicle.plate_number,
      voucher_number: val.voucher_number,
      litres: Number(val.litres),
      cost_usd: Number(val.cost_usd),
      currency: "USD",
      odometer_km: Number(val.odometer_km),
      logged_by: actor.id,
      logged_by_name: actor.name,
      logged_at: new Date().toISOString()
    };

    req.db.vehicle_fuel_logs.push(fuelLog);
    req.store.audit(req.db, actor, "vehicle_fuel_log", fuelLog.id, "FUEL_LOGGED", null, fuelLog);

    return res.status(201).json({ success: true, data: fuelLog });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const getFleetSummary = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Management", "Operations", "Supervisor", "Finance", "Fleet & Facilities"]);

    const vehicles = req.db.vehicles || [];
    const trips = req.db.vehicle_dispatches || [];
    const fuelLogs = req.db.vehicle_fuel_logs || [];

    const summary = {
      total_vehicles: vehicles.length,
      available_vehicles: vehicles.filter((v) => v.status === "AVAILABLE").length,
      dispatched_vehicles: vehicles.filter((v) => v.status === "DISPATCHED").length,
      maintenance_vehicles: vehicles.filter((v) => v.status === "MAINTENANCE" || v.status === "GROUNDED").length,
      active_trips: trips.filter((t) => t.status === "ACTIVE").length,
      completed_trips: trips.filter((t) => t.status === "COMPLETED").length,
      total_fuel_usd: Number(fuelLogs.reduce((sum, f) => sum + (f.cost_usd || 0), 0).toFixed(2))
    };

    return res.json({ success: true, data: summary });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export function updateVehicleLicence(req, res) {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Fleet & Facilities"]);
    const expiry = req.body?.licence_expiry_date;
    const parsed = typeof expiry === "string" && /^\d{4}-\d{2}-\d{2}$/.test(expiry) ? new Date(expiry + "T00:00:00Z") : null;
    if (!parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== expiry) {
      return res.status(400).json({ success: false, message: "Enter a valid vehicle licence expiry date." });
    }
    const vehicle = (req.db.vehicles || []).find(item => item.id === req.params.id);
    if (!vehicle) return res.status(404).json({ success: false, message: "Vehicle not found." });
    const previous = vehicle.licence_expiry_date ?? null;
    if (previous !== expiry) {
      vehicle.licence_expiry_date = expiry;
      for (const notice of req.db.notifications || []) {
        if (notice.type === "fleet_licence_expiry" && notice.destination?.id === vehicle.id && notice.expiry_date !== expiry) {
          notice.resolved_at ??= new Date().toISOString();
        }
      }
      req.store.audit(req.db, actor, "vehicle", vehicle.id, "VEHICLE_LICENCE_UPDATED",
        { licence_expiry_date: previous }, { licence_expiry_date: expiry });
    }
    return res.json({ success: true, data: vehicle });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
}
