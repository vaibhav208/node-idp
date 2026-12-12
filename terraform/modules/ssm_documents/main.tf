# Versioned IDP SSM Documents, built from scripts in the repo. Remote work on
# servers runs only through these documents, never free-form
# AWS-RunShellScript. Documents that take input declare each parameter with an
# allowedPattern (from M0.4b); a script reads them as {{ name }} substitutions.

variable "documents" {
  description = "name => { description, script (file contents), timeout_seconds, parameters }"
  type = map(object({
    description     = string
    script          = string
    timeout_seconds = number
    parameters = optional(map(object({
      type           = string
      description    = string
      allowedPattern = string
      default        = optional(string)
    })), {})
  }))
}

resource "aws_ssm_document" "this" {
  for_each = var.documents

  name            = each.key
  document_type   = "Command"
  document_format = "JSON"
  target_type     = "/AWS::EC2::Instance"

  content = jsonencode({
    schemaVersion = "2.2"
    description   = each.value.description
    parameters    = each.value.parameters
    mainSteps = [{
      action = "aws:runShellScript"
      name   = "run"
      precondition = {
        StringEquals = ["platformType", "Linux"]
      }
      inputs = {
        timeoutSeconds = tostring(each.value.timeout_seconds)
        runCommand     = split("\n", trimspace(each.value.script))
      }
    }]
  })
}

output "names" {
  value = sort(keys(aws_ssm_document.this))
}
