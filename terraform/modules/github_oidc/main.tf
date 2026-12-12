# GitHub Actions OIDC identity provider (one per AWS account). Deploy roles
# that trust it are created per app environment by the app-deploy-access
# stack (D15, D19); this module only registers the issuer.

resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
  # No thumbprint_list: AWS validates GitHub's certificate through its own
  # trusted CA store for this issuer.
}

output "arn" {
  value = aws_iam_openid_connect_provider.github.arn
}
