{{- define "taskhandoff.checkRecovery" -}}
{{- $release := .root.Release -}}
{{- $values := .root.Values -}}
{{- $claimName := default .name $values.agentStorage.existingClaim -}}
{{- $config := .config -}}
{{- $claim := lookup "v1" "PersistentVolumeClaim" $release.Namespace $claimName -}}
{{- if and $release.IsUpgrade (not $config) -}}
  {{- fail "Upgrade requires the live retained profile; restore it or check the release and system namespace" -}}
{{- end -}}
{{- if $config -}}
  {{- include "taskhandoff.requireOwner" (dict "object" $config "release" $release) -}}
  {{- $previous := mustFromJson (index $config.data "profile.json") -}}
  {{- range $key := list "version" "namespace" "serviceAccountName" "architecture" "security" "storage" -}}
    {{- if ne (toJson (get $previous $key)) (toJson (get $.profile $key)) -}}
      {{- fail (printf "Restore the original %s from the retained profile before upgrade or reinstall" $key) -}}
    {{- end -}}
  {{- end -}}
  {{- $original := get $config.metadata.annotations "taskhandoff.com/agent-claim" -}}
  {{- if or (ne $original $claimName) (not $claim) -}}
    {{- fail "Cannot verify the original Agent claim; restore the retained volume and its binding before recovery" -}}
  {{- end -}}
{{- else if and $claim (not $values.agentStorage.existingClaim) -}}
  {{- fail "A retained Agent PVC without its profile cannot be adopted" -}}
{{- end -}}
{{- if $claim -}}
  {{- if $values.agentStorage.existingClaim -}}
    {{- if ne (get (default dict $claim.metadata.annotations) "taskhandoff.com/agent-owner") (include "taskhandoff.owner" .root) -}}
      {{- fail "An external Agent claim must be exclusively reserved for this release" -}}
    {{- end -}}
  {{- else -}}
    {{- include "taskhandoff.requireOwner" (dict "object" $claim "release" $release) -}}
  {{- end -}}
  {{- if or $claim.metadata.deletionTimestamp (not (deepEqual $claim.spec.accessModes (list "ReadWriteOncePod"))) (and $values.storageClassName (ne $claim.spec.storageClassName $values.storageClassName)) -}}
    {{- fail "Restore the original ReadWriteOncePod Agent claim and storage class" -}}
  {{- end -}}
{{- else if $values.agentStorage.existingClaim -}}
  {{- fail "External Agent claim verification requires the live PVC" -}}
{{- end -}}
{{- end -}}

{{- define "taskhandoff.runtimePolicy" -}}
{{- $policy := dict "enabled" true "mode" "standard" -}}
{{- if or .config .values.agentStorage.existingClaim -}}
  {{- $policy = dict "enabled" false "mode" "signed" -}}
  {{- if and .config (hasKey .config.metadata.annotations "taskhandoff.com/runtime-policy") -}}
    {{- $saved := fromJson (get .config.metadata.annotations "taskhandoff.com/runtime-policy") -}}
    {{- if or (not (kindIs "bool" $saved.enabled)) (not (has $saved.mode (list "standard" "signed"))) -}}
      {{- fail "Invalid retained runtime policy; restore the reviewed profile before continuing" -}}
    {{- end -}}
    {{- $policy = dict "enabled" $saved.enabled "mode" $saved.mode -}}
  {{- end -}}
{{- end -}}
{{- if hasKey .values "enabled" -}}
  {{- $_ := set $policy "enabled" .values.enabled -}}
{{- end -}}
{{- if hasKey .values "admissionMode" -}}
  {{- $_ := set $policy "mode" .values.admissionMode -}}
{{- end -}}
{{- toJson $policy -}}
{{- end -}}
