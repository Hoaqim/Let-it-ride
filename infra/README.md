# infra

Terraform for the whole stack. State is local, so the tfstate file sits right next to these. Everything is named off the project variable, which defaults to letitride, in eu-central-1.

## Before you start

You need AWS credentials that can create the resources, plus terraform, docker, and git. Confirm the credentials resolve.

    aws sts get-caller-identity

## Variables

It is all driven by variables.tf.

| name | default | what it does |
| --- | --- | --- |
| image_tag | required, no default | immutable image tag to deploy, usually the git short sha |
| house_bot | off | on rigs the auction, off is the honest control |
| gateway_count | 2 | gateway tasks behind the load balancer |
| github_repo | Hoaqim/Let-it-ride | the repo allowed to assume the deploy role over OIDC |
| create_oidc_provider | false | false reuses the GitHub OIDC provider the account already has |

Region defaults to eu-central-1 and project to letitride, change them if you want. image_tag has no default on purpose. The ECR repo is immutable, so there is no latest tag to fall back on, and every deploy is pinned to a real commit.

## First deploy

The image has to be in ECR before a service can start, so the repo is created first, the image is pushed, then the rest goes up.

1. Init and create only the repo.

        cd infra
        terraform init
        terraform apply -target=aws_ecr_repository.app -var image_tag=bootstrap

2. Build, tag with the git sha, and push.

        SHA=$(git rev-parse --short HEAD)
        REPO=$(terraform output -raw ecr_repository_url)
        aws ecr get-login-password --region eu-central-1 | docker login --username AWS --password-stdin "${REPO%%/*}"
        docker build --platform linux/amd64 -t "$REPO:$SHA" ../app
        docker push "$REPO:$SHA"

3. Apply everything else.

        terraform apply -var image_tag="$SHA"

4. Check it answers.

        curl http://$(terraform output -raw alb_dns_name)/health

If that last apply fails saying the OIDC provider already exists, your account already has one. Leave create_oidc_provider on false and it reuses that one instead of trying to make a second.

## Shipping changes after that

You do not run terraform for app changes. Push to main and GitHub Actions builds the image and rolls both services. The only setup is the repo secret AWS_ROLE_ARN, which is the github_actions_role_arn output.

The services are told to ignore changes to their task definition so terraform and CI never fight over it. The trade is that anything baked into the task definition, the house_bot flag for example, needs a manual roll after an apply. That step is in the runbook.

## Tear it down

    terraform destroy -var image_tag=teardown

The ALB and the Fargate tasks are the only things that cost real money, and this removes them with everything else terraform made. It leaves the shared GitHub OIDC provider alone, since the stack reads it through a data source rather than owning it.

Two things terraform never sees, because the app creates them at runtime: the per-gateway fan-out queues and the Lambda log group. A clean shutdown deletes the queues itself, but check for leftovers.

    aws sqs list-queues --region eu-central-1 --queue-name-prefix letitride-fanout

Delete any that remain, and /aws/lambda/letitride-house-bot, for a spotless account.
