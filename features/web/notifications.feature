Feature: Notifications from the web client
  The web client can tell the user about a reply while they are doing something
  else. There are two ways, each with its own switch on the settings page
  Appearance: Notify when unfocused works while the web client is open, and Push
  to this browser also works when it is closed.

  Rule: Notifications are off until the user allows them, in each browser

    Scenario: The user turns notifications on
      Given the browser has not been asked about notifications before
      When the user turns on Notify when unfocused
      Then the browser asks the user whether Shore may show notifications

    Scenario Outline: Notifications that can't be shown
      Given <obstacle>
      When the user opens the settings page Appearance
      Then the user is told that <reason>

      Examples:
        | obstacle                                           | reason                                    |
        | the browser blocks notifications from Shore        | they are blocked in the browser or system |
        | Shore is open over plain HTTP from another machine | they need HTTPS or localhost              |

  Rule: An open web client notifies the user only of what they aren't looking at

    Background:
      Given Notify when unfocused is on
      And ada's thread "Garden" is open in the web client

    Scenario: A reply arrives while Shore is in the background
      Given the web client does not have the focus
      When a reply arrives in "Garden"
      Then the user is notified with the names of the thread and the character, and what ada wrote

    Scenario: A reply arrives in another thread
      Given the web client does not have the focus
      When a reply arrives in ada's thread "Roof"
      Then the user is notified of that as well

    Scenario: An error is worth a notification too
      Given the web client does not have the focus
      When the reply that ada is writing fails
      Then the user is notified with what went wrong

    Scenario: The user is looking at Shore
      Given the web client has the focus
      When a reply arrives in "Garden"
      Then the user is not notified

    Scenario: Only the newest reply of a thread is announced
      Given the user has been notified of a reply in "Garden"
      When another reply arrives in "Garden" while the user is still elsewhere
      Then its notification takes the place of the first one

    Scenario: The notifications go when the user comes back
      Given the user has been notified of replies in "Garden" and "Roof"
      When the web client gets the focus
      Then both notifications are gone

    Scenario: A click opens the thread
      Given the user has been notified of a reply in "Roof"
      When the user clicks that notification
      Then the web client comes to the front with "Roof" open

  Rule: A browser that takes pushes is notified while the web client is closed

    Scenario: The user turns pushes on
      When the user turns on Push to this browser
      Then the browser is notified of the replies that the config announces, also when Shore is closed there
      And that lasts until the user turns it off or signs out in that browser

    Scenario: No reply is announced twice
      Given both switches are on
      When a reply arrives while the web client is open but does not have the focus
      Then the web client shows no notification of its own, and leaves it to the push

    Scenario Outline: A push while Shore is open in the browser it is for
      Given Push to this browser is on
      And <state>
      When a reply is announced
      Then the user <outcome>

      Examples:
        | state                                               | outcome                              |
        | the web client has the focus                        | is not notified                      |
        | the web client is on the screen of the user's phone | is not notified                      |
        | the web client is open, but does not have the focus | is notified                          |
        | the phone has put the web client to sleep           | is notified, at most 2 seconds later |

    Scenario: Only the newest push of a thread stays
      Given the user has got a push about "Garden" and one about "Roof"
      When another reply in "Garden" is pushed
      Then its notification takes the place of the one about "Garden", if the browser can replace one
      And the one about "Roof" stays

    Scenario: A click on a push
      Given the user has got a push about a reply in ada's thread "Roof"
      When the user clicks it
      Then an open Shore window comes to the front with "Roof" open, or a new one opens there if there is none

    Scenario: A click on a push that isn't about a thread
      Given the user has got a push that warns them about their usage
      When the user clicks it
      Then an open Shore window comes to the front, or Shore is opened if there is none

    Scenario Outline: A quick reply to someone who is right there isn't pushed
      Given Push to this browser is on
      And <state>
      When ada finishes a reply in "Garden" after <time>
      Then the reply is not pushed

      Examples:
        | state                                            | time       |
        | the user has read "Garden" in the last 2 minutes | 20 seconds |
        | "Garden" is open in one of the user's clients    | 10 seconds |

    Scenario: The daemon can't take the browser's pushes
      Given the daemon refuses the push address that the browser gives it
      When the user turns on Push to this browser
      Then the switch stays off, and the user is told why
