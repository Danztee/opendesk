output "mx" {
  description = "The host the inbound domain's MX record points at."
  value       = "inbound-smtp.${data.aws_region.current.region}.amazonaws.com"
}

output "dead_letter_queue_url" {
  description = "Messages the API did not take after every retry."
  value       = aws_sqs_queue.dead.url
}
