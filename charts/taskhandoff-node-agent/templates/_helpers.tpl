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
{{- end -}}
