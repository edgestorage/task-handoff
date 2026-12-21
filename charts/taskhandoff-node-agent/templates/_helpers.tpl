{{- define "taskhandoff.name" -}}
{{- printf "%s-node-agent" .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- define "taskhandoff.labels" -}}
app.kubernetes.io/name: taskhandoff-node-agent
app.kubernetes.io/instance: {{ .Release.Name | quote }}
{{- end -}}
{{- define "taskhandoff.keep" -}}
annotations:
  helm.sh/resource-policy: keep
  argocd.argoproj.io/sync-options: Prune=false,Delete=false
  kustomize.toolkit.fluxcd.io/prune: disabled
{{- end -}}
{{- define "taskhandoff.owner" -}}
{{- printf "%s/%s" .Release.Namespace .Release.Name -}}
{{- end -}}
{{- define "taskhandoff.requireOwner" -}}
{{- $metadata := .object.metadata -}}
{{- $annotations := default dict $metadata.annotations -}}
{{- if or $metadata.deletionTimestamp (ne (get $annotations "meta.helm.sh/release-name") .release.Name) (ne (get $annotations "meta.helm.sh/release-namespace") .release.Namespace) (ne (get (default dict $metadata.labels) "app.kubernetes.io/managed-by") "Helm") -}}
{{- fail (printf "Cannot adopt %s outside this Helm release" $metadata.name) -}}
{{- end -}}
{{- end -}}
{{- define "taskhandoff.workloadNamespace" -}}
{{- if .Values.workloadNamespace -}}
{{- .Values.workloadNamespace -}}
{{- else -}}
{{- $owner := include "taskhandoff.owner" . -}}
{{- printf "th-%s-%s" (replace "/" "-" $owner | replace "." "-" | trunc 47 | trimAll "-") (sha256sum $owner | trunc 12) -}}
{{- end -}}
{{- end -}}
