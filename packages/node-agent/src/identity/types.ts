export type NodeAgentControlPlanePairing = {
  id: string;
  /** Local Control Plane installation identity used for business attribution. */
  canonicalControlPlaneId?: string;
  keyId: string;
  name?: string;
  secret: string;
  pairedAt: string;
  revokedAt?: string;
  updatedAt: string;
};

export type PublicNodeAgentControlPlanePairing = Omit<NodeAgentControlPlanePairing, "secret" | "canonicalControlPlaneId"> & {
  current: boolean;
};

export type NodeAgentControlPlaneConnection = {
  id: string;
  pairingKeyId: string;
  name?: string;
  url: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type NodeAgentIdentity = {
  nodeId: string;
  createdAt: string;
  updatedAt: string;
  controlPlanePairings?: NodeAgentControlPlanePairing[];
  controlPlaneConnections?: NodeAgentControlPlaneConnection[];
};
