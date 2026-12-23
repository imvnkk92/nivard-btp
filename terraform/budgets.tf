# Alerte de budget : e-mail quand les dépenses AWS approchent de 20 USD par mois.
resource "aws_budgets_budget" "monthly" {
  name         = "nivard-budget-mensuel"
  budget_type  = "COST"
  limit_amount = "20"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  # 80 % du budget réellement dépensé (16 USD)
  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [aws_sns_topic_subscription.email.endpoint]
  }

  # Prévision de dépassement de 100 % avant la fin du mois
  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = [aws_sns_topic_subscription.email.endpoint]
  }
}
