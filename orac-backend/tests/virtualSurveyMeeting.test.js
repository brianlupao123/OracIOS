// backend/tests/virtualSurveyMeeting.test.js
//
// Virtual Surveys booking, video access, and manual notes.

import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import surveysRouter from "../src/modules/surveys/routes.js";
import { assertQuoteReadyToSend } from "../src/stateMachine.js";

import {
  bookSurvey,
  listSurveys,
  getSurveyMeetingAccess,
  completeSurveyWithNotes,
  getSurveySummary
} from "../src/controllers/surveyController.js";

import {
  provisionDailyRoom,
  generateMeetingToken
} from "../src/services/videoMeetingService.js";

function createMockReqRes({ user, body = {}, params = {}, query = {}, db = {} }) {
  let statusCode = 200;
  let responseData = null;

  const req = {
    user: user || { id: "u-specialist", role: "Operations", name: "Technical Specialist" },
    body,
    params,
    query,
    db: {
      users: [
        { id: "u-specialist", role: "Operations", name: "Technical Specialist" },
        { id: "u-client", role: "Client Viewer", name: "Plant Engineer", client_id: "c-zimplats" }
      ],
      virtual_technical_surveys: [],
      quotes: [],
      quote_lines: [],
      audit_logs: [],
      ...db
    },
    store: {
      id(prefix) {
        return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
      },
      audit(dbObj, actor, entityType, entityId, action, oldV, newV) {
        dbObj.audit_logs = dbObj.audit_logs || [];
        dbObj.audit_logs.push({
          entity_type: entityType,
          entity_id: entityId,
          action,
          actor_id: actor.id,
          created_at: new Date().toISOString()
        });
      }
    }
  };

  const res = {
    status(code) {
      statusCode = code;
      return res;
    },
    json(data) {
      responseData = data;
      return res;
    },
    getStatus() {
      return statusCode;
    },
    getData() {
      return responseData;
    }
  };

  return { req, res };
}

test("Virtual Surveys: books appointment and provisions Daily WebRTC room", async () => {
  const { req, res } = createMockReqRes({
    body: {
      client_id: "c-zimplats",
      client_name: "Zimplats SMC",
      equipment_tag_id: "TAG-PU-101",
      equipment_tag_name: "Primary Slurry Feed Pump PU-101",
      mine_site: "ZIMPLATS_SMC",
      scheduled_at: new Date(Date.now() + 86400000).toISOString(),
      duration_minutes: 60,
      host_specialist_id: "u-specialist",
      host_specialist_name: "Technical Specialist",
      client_engineer_name: "Eng. Chitepo",
      client_engineer_email: "chitepo@zimplats.co.zw"
    }
  });

  await bookSurvey(req, res);

  assert.equal(res.getStatus(), 201);
  const data = res.getData();
  assert.equal(data.success, true);
  assert.equal(data.data.client_name, "Zimplats SMC");
  assert.equal(data.data.meeting_room_url, null);
  assert.equal(data.data.meeting_is_mock, true);
  assert.equal(req.db.virtual_technical_surveys.length, 1);
});

test("Virtual Surveys: generates secure participant access token with host privileges", async () => {
  const { req, res } = createMockReqRes({
    db: {
      virtual_technical_surveys: [
        {
          id: "srv-101",
          survey_number: "VTS-000101",
          client_id: "c-zimplats",
          meeting_room_name: "orac-vts-000101",
          meeting_room_url: "https://orac-systems.daily.co/orac-vts-000101",
          host_specialist_id: "u-specialist"
        }
      ]
    },
    params: { id: "srv-101" }
  });

  await getSurveyMeetingAccess(req, res);

  assert.equal(res.getStatus(), 200);
  const data = res.getData();
  assert.equal(data.success, true);
  assert.equal(data.data.is_host, true);
  assert.ok(data.data.token);
});

test("Virtual Surveys: records technical wear depth and relining assessment notes", () => {
  const { req, res } = createMockReqRes({
    db: {
      virtual_technical_surveys: [
        {
          id: "srv-102",
          survey_number: "VTS-000102",
          client_id: "c-zimplats",
          status: "SCHEDULED"
        }
      ]
    },
    params: { id: "srv-102" },
    body: {
      wear_assessment_notes: "Inspected cyclone slurry distributor shell. High wear on quadrant 3.",
      wear_depth_mm: 7.8,
      recommended_lining_spec: "15mm 40-Shore Natural Rubber Tile Lining"
    }
  });

  completeSurveyWithNotes(req, res);

  assert.equal(res.getStatus(), 200);
  const data = res.getData();
  assert.equal(data.success, true);
  assert.equal(data.data.status, "COMPLETED");
  assert.equal(data.data.wear_depth_mm, 7.8);
  assert.equal(req.db.audit_logs.length, 1);
});

test("Virtual Surveys: saves observations without a measurement, completion or quotation", () => {
  const survey = { id: "review-fixture", status: "SCHEDULED" };
  const { req, res } = createMockReqRes({
    db: { virtual_technical_surveys: [survey] },
    params: { id: survey.id },
    body: {
      wear_assessment_notes: "No conveyor or belt problem was found. No measurements were taken.",
      wear_depth_mm: null,
      recommended_lining_spec: null,
      mark_complete: false
    }
  });
  completeSurveyWithNotes(req, res);
  assert.equal(res.getStatus(), 200);
  assert.equal(survey.wear_depth_mm, null);
  assert.equal(survey.recommended_lining_spec, null);
  assert.equal(survey.status, "SCHEDULED");
  assert.deepEqual(req.db.quotes, []);
  assert.equal(req.db.audit_logs.at(-1).action, "SURVEY_NOTES_SAVED");

  req.body.mark_complete = true;
  completeSurveyWithNotes(req, res);
  assert.equal(res.getStatus(), 200);
  assert.equal(survey.status, "COMPLETED");
  assert.deepEqual(req.db.quotes, []);
});

test("Virtual Surveys: cancelled surveys keep their existing findings", () => {
  const original = { id: "cancelled-fixture", status: "CANCELLED", wear_assessment_notes: "Earlier notes" };
  const survey = { ...original };
  const { req, res } = createMockReqRes({
    db: { virtual_technical_surveys: [survey] },
    params: { id: survey.id },
    body: { wear_assessment_notes: "This change must be refused.", mark_complete: true }
  });
  completeSurveyWithNotes(req, res);
  assert.equal(res.getStatus(), 409);
  assert.deepEqual(survey, original);
  assert.deepEqual(req.db.audit_logs, []);
});

test("Virtual Surveys: an old browser cannot generate a quotation or modify a survey", async (t) => {
  const input = {
    db: {
      virtual_technical_surveys: [{ id: "old-browser-fixture", status: "SCHEDULED" }],
      quotes: [], quote_lines: [], audit_logs: []
    }
  };
  const original = structuredClone(input.db);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.db = input.db;
    req.user = { id: "test-sales", role: "Sales" };
    next();
  });
  app.use(surveysRouter);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/surveys/old-browser-fixture/extract-ai-scope";
  for (const _attempt of [1, 2]) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        auto_create_quote: true,
        transcript_text: "No measurement was taken and no work was requested."
      })
    });
    assert.equal(response.status, 410);
    assert.match((await response.json()).message, /retired.*Refresh/);
  }
  assert.deepEqual(input.db, original);
});

test("Virtual Surveys: a legacy generated estimate cannot be issued, even with complete pricing", () => {
  const quote = { id: "legacy-survey-estimate", client_id: "training-client", survey_id: "training-survey", tax_approved: true };
  const db = { quote_lines: [{ quotation_id: quote.id, quantity: 1, unit_price: 100 }] };
  assert.throws(() => assertQuoteReadyToSend(db, quote), { code: "SURVEY_ESTIMATE_REQUIRES_REPLACEMENT", status: 409 });
  const { survey_id, ...reviewedQuote } = quote;
  assert.doesNotThrow(() => assertQuoteReadyToSend(db, reviewedQuote));
});

test("Virtual Surveys: unlinked viewers are denied for list and join", async () => {
  const fixture = {
    user: { id: "u-unlinked" },
    params: { id: "srv-101" },
    db: {
      users: [{ id: "u-unlinked", role: "Client Viewer", is_active: true }],
      virtual_technical_surveys: [{ id: "srv-101", client_id: "c-zimplats", meeting_room_name: "survey-101" }]
    }
  };
  const listing = createMockReqRes(fixture);
  listSurveys(listing.req, listing.res);
  assert.equal(listing.res.getStatus(), 403);
  const access = createMockReqRes(fixture);
  await getSurveyMeetingAccess(access.req, access.res);
  assert.equal(access.res.getStatus(), 403);
});

test("Virtual Surveys: Daily uses the scheduled end and refuses provider errors", async (t) => {
  const previousKey = process.env.DAILY_API_KEY;
  process.env.DAILY_API_KEY = "test-only";
  t.after(() => {
    if (previousKey === undefined) delete process.env.DAILY_API_KEY;
    else process.env.DAILY_API_KEY = previousKey;
  });

  const start = new Date(Date.now() + 24 * 60 * 60_000);
  let roomRequest;
  t.mock.method(globalThis, "fetch", async (_, request) => {
    roomRequest = JSON.parse(request.body);
    return { ok: true, json: async () => ({ name: "future-survey", url: "https://orac-test.daily.co/future-survey" }) };
  });
  const result = await provisionDailyRoom("test", "future-survey", 60, start.toISOString());
  assert.equal(result.is_mock, false);
  assert.equal(roomRequest.properties.exp, Math.floor((start.getTime() + 90 * 60_000) / 1000));
  assert.equal(roomRequest.privacy, "private");

  globalThis.fetch.mock.mockImplementation(async () => ({ ok: false }));
  await assert.rejects(provisionDailyRoom("test", "future-survey", 60, start.toISOString()), { statusCode: 503 });
  await assert.rejects(generateMeetingToken("future-survey", "Test user"), { statusCode: 503 });
});

test("Virtual Surveys: production without Daily credentials refuses live booking", async (t) => {
  const priorMode = process.env.NODE_ENV;
  const priorKey = process.env.DAILY_API_KEY;
  process.env.NODE_ENV = "production";
  delete process.env.DAILY_API_KEY;
  t.after(() => {
    if (priorMode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = priorMode;
    if (priorKey !== undefined) process.env.DAILY_API_KEY = priorKey;
  });
  await assert.rejects(provisionDailyRoom("test"), { statusCode: 503 });
  await assert.rejects(generateMeetingToken("test-room", "Test user"), { statusCode: 503 });
});
