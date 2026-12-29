import React from "react";
import { Navigate } from "react-router-dom";

// A link the person cannot use still brings them Home. Home then says why (see returnNotice).
export default function AccessDeniedPage({ reason = "not-found" }) {
  return <Navigate to="/" replace state={{ returned: reason }} />;
}
