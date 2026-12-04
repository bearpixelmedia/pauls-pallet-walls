"use client";

import { useEffect } from "react";
import { currentCampaign } from "@/lib/campaign";

export function CampaignCapture() {
  useEffect(() => { currentCampaign(); }, []);
  return null;
}
